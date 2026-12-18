import SafariServices

// Keeps a copy of the extension settings: Safari drops storage.local of an unsigned extension when it quits.
// {set: {...}} saves them, {get: true} returns them.
class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    func beginRequest(with context: NSExtensionContext) {
        let message = (context.inputItems.first as? NSExtensionItem)?.userInfo?[SFExtensionMessageKey] as? [String: Any]
        if let settings = message?["set"] as? [String: Any] {
            UserDefaults.standard.set(settings, forKey: "settings")
        }
        let response = NSExtensionItem()
        response.userInfo = [SFExtensionMessageKey: UserDefaults.standard.dictionary(forKey: "settings") ?? [:]]
        context.completeRequest(returningItems: [response], completionHandler: nil)
    }
}
