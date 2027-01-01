import XCTest

@testable import ChatCompanion

@MainActor final class MemoryStore: PairingStore {
  var failClear = false
  var failSave = false
  var value: Pairing?
  func load() throws -> Pairing? { value }
  func save(_ value: Pairing) throws {
    if failSave { throw CompanionError.message("Locked") }
    self.value = value
  }
  func clear() throws {
    if failClear { throw CompanionError.message("Locked") }
    value = nil
  }
}
@MainActor final class FakeClient: CompanionClient {
  var sent: [SendRequest] = []
  var failSend = false
  var delaySend = false
  var sendGate: CheckedContinuation<Run, Error>?
  var gate: CheckedContinuation<Snapshot, Error>?
  var delaySnapshot = false
  var failSnapshot = false
  var snapshotFailure: Error?
  var invalidated = false
  var historyValue = History(sessionId: nil, messages: [], hasMore: false)
  var historyValues: [String: History] = [:]
  var delayHistory = false
  var historyGate: CheckedContinuation<History, Error>?
  var historyFailure: Error?
  var receiptRequests: [String] = []
  var receiptFailure: Error?
  var receiptOverride: Run?
  var snapshotValue = Snapshot(
    version: 1, familiars: [Familiar(id: "astra", name: "astra", displayName: "Astra")],
    sessions: [], activeRun: nil)
  func snapshot() async throws -> Snapshot {
    if delaySnapshot {
      delaySnapshot = false
      return try await withCheckedThrowingContinuation { gate = $0 }
    }
    if let snapshotFailure { throw snapshotFailure }
    if failSnapshot { throw URLError(.timedOut) }
    return snapshotValue
  }
  func history(familiarId: String) async throws -> History {
    if let historyFailure { throw historyFailure }
    if delayHistory {
      delayHistory = false
      return try await withCheckedThrowingContinuation { historyGate = $0 }
    }
    return historyValues[familiarId] ?? historyValue
  }
  func send(_ request: SendRequest) async throws -> Run {
    sent.append(request)
    if delaySend { return try await withCheckedThrowingContinuation { sendGate = $0 } }
    if failSend { throw URLError(.networkConnectionLost) }
    return Run(
      id: request.requestId, familiarId: request.familiarId, status: "running", messages: [])
  }
  func run(id: String) async throws -> Run {
    receiptRequests.append(id)
    if let receiptFailure { throw receiptFailure }
    if let receiptOverride { return receiptOverride }
    return Run(
      id: id, familiarId: "astra", status: "completed",
      messages: [Message(id: "reply", role: "assistant", text: "Hello")])
  }
  func stop(id: String) async throws {}
  var answers: [ApprovalAnswer] = []
  var answerFailure: Error?
  var logEntries: [PermissionLogEntry] = []
  func answer(_ answer: ApprovalAnswer) async throws -> ApprovalResult {
    answers.append(answer)
    if let answerFailure { throw answerFailure }
    guard answer.decision == "allow" else { return ApprovalResult(status: "declined") }
    return ApprovalResult(
      status: "allowed",
      run: Run(id: answer.requestId, familiarId: "astra", status: "running", messages: []))
  }
  func permissionLog() async throws -> PermissionLog { PermissionLog(entries: logEntries) }
  func invalidate() { invalidated = true }
}

@MainActor final class ModelTests: XCTestCase {
  func pairing() -> Pairing {
    Pairing(
      endpoint: URL(string: "https://192.168.1.2:8443")!, token: String(repeating: "a", count: 64),
      fingerprint: String(repeating: "b", count: 64))
  }
  func model(_ client: FakeClient, _ suppliedStore: MemoryStore? = nil) -> CompanionModel {
    let store = suppliedStore ?? MemoryStore()
    store.value = pairing()
    return CompanionModel(
      store: store, persistence: TestCompanionPersistence(), installationID: Data(repeating: 7, count: 16), makeClient: { _ in client }, localNetworkBlocks: { _ in false })
  }
  func link() -> String {
    "coven-chat://pair?endpoint=https://192.168.1.2:8443&token=\(String(repeating: "a", count: 64))&fingerprint=\(String(repeating: "b", count: 64))"
  }
  func testConnectReadAndSendUseSelectedFamiliar() async {
    let api = FakeClient()
    let model = model(api)
    await model.refresh()
    XCTAssertTrue(model.connected)
    model.draft = "hello"
    await model.send()
    XCTAssertEqual(api.sent.count, 1)
    XCTAssertEqual(api.sent[0].familiarId, "astra")
    XCTAssertEqual(model.draft, "")
  }
  private let request = Approval(
    id: "request-1", familiarId: "astra", summary: "Create probe.txt", reason: "It needs a file",
    requestedAt: 1, expiresAt: 2)
  private func asking(_ api: FakeClient) -> Snapshot {
    Snapshot(
      version: 1, familiars: api.snapshotValue.familiars, sessions: [], activeRun: nil,
      pendingApprovals: [request])
  }
  func testAnOpenRequestShowsAndAllowNamesOnlyTheRequest() async {
    let api = FakeClient()
    api.snapshotValue = asking(api)
    let model = model(api)
    await model.refresh()
    XCTAssertEqual(model.approval, request)
    XCTAssertTrue(model.canAllow)
    model.draft = "still typing"
    await model.allow(request)
    XCTAssertEqual(api.answers.count, 1)
    XCTAssertEqual(api.answers[0].approvalId, "request-1")
    XCTAssertEqual(api.answers[0].decision, "allow")
    XCTAssertEqual(model.activeRun?.id, api.answers[0].requestId)
    XCTAssertTrue(api.sent.isEmpty)
    XCTAssertEqual(model.draft, "still typing")
    XCTAssertNil(model.approval)
    XCTAssertFalse(model.canAllow, "The allowed turn holds the runtime")
  }
  func testAMacWithoutApprovalsShowsNone() async {
    let api = FakeClient()
    let model = model(api)
    await model.refresh()
    XCTAssertNil(model.approval)
    XCTAssertTrue(model.approvals.isEmpty)
  }
  func testAllowWaitsForTheRunningTurn() async {
    let api = FakeClient()
    api.snapshotValue = asking(api)
    let model = model(api)
    await model.refresh()
    model.draft = "hello"
    api.delaySend = true
    async let sending: Void = model.send()
    await Task.yield()
    await model.allow(request)
    XCTAssertTrue(api.answers.isEmpty)
    api.sendGate?.resume(
      returning: Run(id: "run", familiarId: "astra", status: "completed", messages: []))
    await sending
  }
  func testARefusedAllowIsCertainAndStartsNothing() async {
    let api = FakeClient()
    api.snapshotValue = asking(api)
    api.answerFailure = CompanionError.message("This request is no longer open.")
    let model = model(api)
    await model.refresh()
    await model.allow(request)
    XCTAssertEqual(model.error, "This request is no longer open.")
    XCTAssertNil(model.pendingRunId)
    XCTAssertTrue(model.connected)
    XCTAssertTrue(model.canAllow, "A refusal leaves the phone ready")
  }
  func testAnUncertainAllowIsCheckedAndNeverRepeated() async {
    let api = FakeClient()
    api.snapshotValue = asking(api)
    api.answerFailure = URLError(.timedOut)
    let model = model(api)
    await model.refresh()
    await model.allow(request)
    XCTAssertEqual(api.answers.count, 1)
    XCTAssertNotNil(model.pendingRunId)
    XCTAssertTrue(model.error.contains("Delivery is uncertain"))
    await model.allow(request)
    XCTAssertEqual(api.answers.count, 1, "An uncertain answer blocks a second one")
    await model.refresh()
    XCTAssertNil(model.pendingRunId, "The Mac's receipt settles it")
    XCTAssertEqual(api.answers.count, 1)
  }
  func testDeclineAnswersAndStartsNothing() async {
    let api = FakeClient()
    api.snapshotValue = asking(api)
    let model = model(api)
    await model.refresh()
    api.snapshotValue = Snapshot(
      version: 1, familiars: api.snapshotValue.familiars, sessions: [], activeRun: nil)
    await model.decline(request)
    XCTAssertEqual(api.answers.map(\.decision), ["decline"])
    XCTAssertNil(model.approval)
    XCTAssertNil(model.activeRun)
    XCTAssertNil(model.pendingRunId)
  }
  func testARequestFromAnotherFamiliarIsOfferedButNotAnswerableHere() async {
    let api = FakeClient()
    let other = Approval(
      id: "request-2", familiarId: "sage", summary: "S", reason: nil, requestedAt: 1, expiresAt: 2)
    api.snapshotValue = Snapshot(
      version: 1,
      familiars: api.snapshotValue.familiars + [
        Familiar(id: "sage", name: "sage", displayName: "Sage")
      ],
      sessions: [], activeRun: nil, pendingApprovals: [other])
    let model = model(api)
    await model.refresh()
    XCTAssertNil(model.approval)
    XCTAssertEqual(model.otherApproval, other)
    await model.allow(other)
    XCTAssertTrue(api.answers.isEmpty)
  }
  func testThePermissionLogReadsInPlainWords() async {
    let api = FakeClient()
    api.logEntries = [
      PermissionLogEntry(
        at: 3, event: "action", approvalId: "a", familiarId: "astra", tool: "Write",
        detail: "/p.txt"),
      PermissionLogEntry(
        at: 2, event: "allowed", approvalId: "a", familiarId: "astra", summary: "S",
        device: "iphone"),
    ]
    let model = model(api)
    await model.refresh()
    await model.loadPermissionLog()
    XCTAssertEqual(model.permissionLog?.count, 2)
    XCTAssertEqual(model.permissionLog?[0].line(name: "Astra"), "Astra used Write: /p.txt")
    XCTAssertEqual(model.permissionLog?[1].line(name: "Astra"), "Allowed on iPhone for Astra: S")
  }
  func testUncertainSendIsReconciledWithoutResubmission() async {
    let api = FakeClient()
    api.failSend = true
    let model = model(api)
    await model.refresh()
    model.draft = "hello"
    await model.send()
    XCTAssertNotNil(model.pendingRunId)
    await model.refresh()
    XCTAssertEqual(api.sent.count, 1)
    XCTAssertNil(model.pendingRunId)
  }
  func testForgottenMacCannotReappearFromDelayedResponse() async {
    let api = FakeClient()
    let store = MemoryStore()
    let model = model(api, store)
    api.delaySnapshot = true
    let task = Task { await model.refresh() }
    while api.gate == nil { await Task.yield() }
    model.forget()
    api.gate?.resume(returning: api.snapshotValue)
    await task.value
    XCTAssertNil(model.pairing)
    XCTAssertTrue(model.familiars.isEmpty)
    XCTAssertNil(store.value)
    XCTAssertTrue(api.invalidated)
  }
  func testDiscoveryOvertakesStalledRefreshAndIgnoresLateFailure() async {
    let current = FakeClient()
    let candidate = FakeClient()
    let store = MemoryStore()
    store.value = pairing()
    let model = CompanionModel(
      store: store, persistence: TestCompanionPersistence(),
      installationID: Data(repeating: 7, count: 16),
      makeClient: { $0.endpoint.port == 8443 ? current : candidate })
    current.delaySnapshot = true
    let stalled = Task { await model.refresh() }
    while current.gate == nil { await Task.yield() }
    await model.tryEndpoint(URL(string: "https://192.168.1.3:8444")!)
    XCTAssertTrue(current.invalidated)
    XCTAssertEqual(store.value?.endpoint.port, 8444)
    current.gate?.resume(throwing: URLError(.timedOut))
    await stalled.value
    XCTAssertTrue(model.connected)
    XCTAssertTrue(model.error.isEmpty)
    XCTAssertTrue(candidate.sent.isEmpty)
  }

  func testTimeoutSuggestsCheckingDesktopListener() async {
    let api = FakeClient()
    api.failSnapshot = true
    let model = model(api)
    await model.refresh()
    XCTAssertTrue(model.error.contains("Devices"))
    XCTAssertNotNil(model.pairing)
  }

  func testPairingNetworkErrorsRespectTransportAndCertificate() async {
    let api = FakeClient()
    let model = CompanionModel(
      store: MemoryStore(), persistence: TestCompanionPersistence(),
      installationID: Data(repeating: 7, count: 16), makeClient: { _ in api },
      localNetworkBlocks: { _ in false })
    let tailnetLink = link().replacingOccurrences(of: "192.168.1.2", with: "100.64.1.2")

    api.snapshotFailure = URLError(.timedOut)
    await model.pair(link: tailnetLink)
    XCTAssertTrue(model.error.contains("Tailscale"))
    XCTAssertFalse(model.error.contains("Wi-Fi"))

    api.snapshotFailure = URLError(.serverCertificateUntrusted)
    await model.pair(link: tailnetLink)
    XCTAssertTrue(model.error.contains("secure connection"))
    XCTAssertFalse(model.error.contains("Tailscale"))

    await model.pair(link: link())
    XCTAssertTrue(model.error.contains("secure connection"))
    api.snapshotFailure = URLError(.timedOut)
    await model.pair(link: link())
    XCTAssertTrue(model.error.contains("Devices"))
    XCTAssertTrue(model.error.contains("Wi-Fi"))
  }

  func testDiscoveryCannotInvalidateAnInFlightSend() async {
    let current = FakeClient()
    let candidate = FakeClient()
    candidate.delaySnapshot = true
    let store = MemoryStore()
    store.value = pairing()
    let model = CompanionModel(
      store: store, persistence: TestCompanionPersistence(), installationID: Data(repeating: 7, count: 16), makeClient: { p in p.endpoint.port == 8443 ? current : candidate })
    await model.refresh()
    let task = Task { await model.tryEndpoint(URL(string: "https://192.168.1.2:8444")!) }
    while candidate.gate == nil { await Task.yield() }
    model.draft = "hello"
    current.delaySend = true
    let send = Task { await model.send() }
    while current.sendGate == nil { await Task.yield() }
    candidate.gate?.resume(returning: candidate.snapshotValue)
    await task.value
    XCTAssertFalse(current.invalidated)
    XCTAssertEqual(model.pairing?.endpoint.port, 8443)
    current.sendGate?.resume(throwing: URLError(.networkConnectionLost))
    await send.value
    XCTAssertNotNil(model.pendingRunId)
  }
  func testUncertainSendReconcilesAfterAuthenticatedAddressChange() async {
    let current = FakeClient()
    current.failSend = true
    let candidate = FakeClient()
    let store = MemoryStore()
    store.value = pairing()
    let model = CompanionModel(
      store: store, persistence: TestCompanionPersistence(), installationID: Data(repeating: 7, count: 16), makeClient: { p in p.endpoint.port == 8443 ? current : candidate })
    await model.refresh()
    model.draft = "hello"
    await model.send()
    await model.tryEndpoint(URL(string: "https://192.168.1.2:8444")!)
    XCTAssertEqual(model.pairing?.endpoint.port, 8444)
    XCTAssertNil(model.pendingRunId)
    XCTAssertTrue(candidate.sent.isEmpty)
    XCTAssertEqual(current.sent.count, 1)
  }

  func testForgetClearsMemoryEvenWhenKeychainDeletionFails() async {
    let api = FakeClient()
    let store = MemoryStore()
    let model = model(api, store)
    await model.refresh()
    model.draft = "private"
    store.failClear = true
    model.forget()
    XCTAssertNil(model.pairing)
    XCTAssertTrue(api.invalidated)
    XCTAssertTrue(model.familiars.isEmpty)
    XCTAssertEqual(model.draft, "")
    XCTAssertFalse(model.error.isEmpty)
  }
  func testDeniedLocalNetworkNamesTheSettingUntilAccessReturns() async {
    let api = FakeClient()
    let model = model(api)
    await model.refresh()
    api.failSnapshot = true
    await model.refresh()
    XCTAssertFalse(model.connected)
    XCTAssertNotEqual(model.error, CompanionModel.localNetworkOff)
    model.localNetworkAccess(allowed: false)
    XCTAssertTrue(model.localNetworkDenied)
    XCTAssertEqual(model.status, CompanionModel.localNetworkOffStatus)
    XCTAssertEqual(model.error, CompanionModel.localNetworkOff)
    await model.refresh()
    XCTAssertEqual(model.error, CompanionModel.localNetworkOff, "a retry keeps naming the setting")
    model.localNetworkAccess(allowed: true)
    XCTAssertFalse(model.localNetworkDenied)
    XCTAssertEqual(model.error, "")
    api.failSnapshot = false
    await model.refresh()
    XCTAssertTrue(model.connected)
  }
  func testPairingBlockedByLocalNetworkNamesTheSetting() async {
    let api = FakeClient()
    api.failSnapshot = true
    var probed: [URL] = []
    let model = CompanionModel(
      store: MemoryStore(), persistence: TestCompanionPersistence(), installationID: Data(repeating: 7, count: 16), makeClient: { _ in api },
      localNetworkBlocks: { url in
        probed.append(url)
        return true
      })
    await model.pair(link: link())
    XCTAssertNil(model.pairing)
    XCTAssertEqual(probed.map(\.port), [8443])
    XCTAssertTrue(model.localNetworkDenied)
    XCTAssertEqual(model.error, CompanionModel.localNetworkOff)
  }
  func testPairingFailureWithLocalNetworkAllowedKeepsTheGeneralMessage() async {
    let api = FakeClient()
    api.failSnapshot = true
    let model = CompanionModel(
      store: MemoryStore(), persistence: TestCompanionPersistence(), installationID: Data(repeating: 7, count: 16), makeClient: { _ in api }, localNetworkBlocks: { _ in false })
    await model.pair(link: link())
    XCTAssertFalse(model.localNetworkDenied)
    XCTAssertFalse(model.error.isEmpty)
    XCTAssertNotEqual(model.error, CompanionModel.localNetworkOff)
  }
  func testPairingRefusedByTheMacDoesNotProbeLocalNetwork() async {
    let api = FakeClient()
    api.snapshotValue = Snapshot(version: 2, familiars: [], sessions: [], activeRun: nil)
    var probed = false
    let model = CompanionModel(
      store: MemoryStore(), persistence: TestCompanionPersistence(), installationID: Data(repeating: 7, count: 16), makeClient: { _ in api },
      localNetworkBlocks: { _ in
        probed = true
        return true
      })
    await model.pair(link: link())
    XCTAssertFalse(probed)
    XCTAssertEqual(model.error, "Update both Chat apps before pairing.")
  }
  func testArchiveAndByteLimitDisableSend() async {
    let api = FakeClient()
    api.snapshotValue = Snapshot(
      version: 1, familiars: api.snapshotValue.familiars,
      sessions: [ChatSession(id: "one", familiarId: "astra", title: "Chat", archived: true)],
      activeRun: nil)
    let model = model(api)
    await model.refresh()
    model.draft = "hello"
    XCTAssertFalse(model.canSend)
    await model.send()
    XCTAssertTrue(api.sent.isEmpty)
  }
}
