#if CHAT_MOBILE_TRANSPORT
  import CovenMobile
  import Foundation

  /// One read on a worker thread. The enrollment owner supplies an exclusive
  /// routing lease and a fresh channel per attempt. Never forward a LAN bearer.
  final class RemoteCompanionClient: Sendable {
    private let channel: MobileChannel

    init(stream: any RecordStream, lease: any DeviceLease) throws {
      channel = try MobileChannel(stream: stream, lease: lease)
    }

    func invalidate() { channel.cancel() }

    private struct Request: Encodable {
      let operation = "chat.snapshot.v2"
      let requestId: UUID
    }

    private struct Reply: Decodable {
      let requestId: UUID
      let snapshot: Snapshot
    }

    func snapshot(pairing: inout CovenPairing) throws -> Snapshot {
      defer { channel.close() }
      let request = Request(requestId: UUID())
      let bytes = try JSONEncoder().encode(request)
      try channel.open(&pairing)
      let response = try channel.exchange(bytes)
      let reply = try JSONDecoder().decode(Reply.self, from: response)
      guard reply.requestId == request.requestId, reply.snapshot.version == 1 else {
        throw CocoaError(.coderReadCorrupt)
      }
      return reply.snapshot
    }
  }
#endif
