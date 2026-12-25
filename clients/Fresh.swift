import Foundation
import FoundationModels

// Each invocation is a new, tool-free on-device conversation.
@main struct Fresh {
    static func main() async {
        guard SystemLanguageModel.default.isAvailable else {
            FileHandle.standardError.write(Data("Apple Intelligence unavailable.\n".utf8))
            exit(1)
        }
        if CommandLine.arguments.dropFirst().first == "--check" {
            print("available")
            return
        }
        guard let message = String(data: FileHandle.standardInput.readDataToEndOfFile(), encoding: .utf8),
              !message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            exit(2)
        }
        do {
            let reply = try await LanguageModelSession().respond(to: message)
            print(reply.content)
        } catch {
            FileHandle.standardError.write(Data("The local model could not answer this question.\n".utf8))
            exit(1)
        }
    }
}
