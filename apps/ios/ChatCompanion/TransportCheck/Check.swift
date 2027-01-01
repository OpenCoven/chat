#if os(iOS)
  import CryptoKit
  import SwiftUI

  @main struct Check: App {
    @State private var status = "Connecting to your Mac…"
    var body: some Scene {
      WindowGroup {
        VStack(spacing: 18) {
          Text("Chat transport check").font(.title2.bold())
          Text(status).multilineTextAlignment(.center)
        }.padding().task {
          status = await Task.detached {
            let docs = URL.documentsDirectory
            let input = docs.appendingPathComponent("fixture.json")
            let result = docs.appendingPathComponent("result.txt")
            do {
              let fixture = try Data(contentsOf: input)
              let digest = SHA256.hash(data: fixture).map { String(format: "%02x", $0) }.joined()
              let report = try Disposable.verify(fixture)
              try FileManager.default.removeItem(at: input)
              try "\(digest)\n\(report)\n".write(to: result, atomically: true, encoding: .utf8)
              return report
            } catch {
              try? "FAILED\n".write(to: result, atomically: true, encoding: .utf8)
              return "Check failed. Verify local network access and use a fresh fixture."
            }
          }.value
        }
      }
    }
  }
#else
  import Foundation

  @main struct Check {
    static func main() throws {
      let input = URL(fileURLWithPath: CommandLine.arguments[1])
      print(try Disposable.verify(Data(contentsOf: input)))
    }
  }
#endif
