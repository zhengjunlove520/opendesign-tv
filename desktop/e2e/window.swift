import AppKit
import ApplicationServices
import CoreGraphics

// Probe without prompting or changing TCC. Hosted runners use startup checks.
if CommandLine.arguments[1] == "Accessibility" {
  exit(AXIsProcessTrusted() ? 0 : 3)
}

// A Dock entry or a healthy helper alone cannot prove that ShipIt reopened the UI.
let pid = pid_t(CommandLine.arguments[1])!
let expected = URL(fileURLWithPath: CommandLine.arguments[2]).resolvingSymlinksInPath()
guard let app = NSRunningApplication(processIdentifier: pid),
      app.executableURL?.resolvingSymlinksInPath().path == expected.path else { exit(1) }
if CommandLine.arguments[3] == "Dialog" {
  guard AXIsProcessTrusted() else {
    FileHandle.standardError.write(Data("Upgrade dialogs require Accessibility permission for the test runner\n".utf8))
    exit(3)
  }
  let message = CommandLine.arguments[4], button = CommandLine.arguments[5]
  let target = AXUIElementCreateApplication(pid)
  func attribute(_ item: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    AXUIElementCopyAttributeValue(item, name as CFString, &value)
    return value
  }
  func children(_ item: AXUIElement) -> [AXUIElement] {
    attribute(item, kAXChildrenAttribute) as? [AXUIElement] ?? []
  }
  func controls(_ parent: AXUIElement, _ depth: Int = 0) -> [AXUIElement] {
    var result = [AXUIElement]()
    for child in children(parent) {
      if depth < 8 && attribute(child, kAXRoleAttribute) as? String == kAXGroupRole {
        result.append(contentsOf: controls(child, depth + 1))
      } else {
        result.append(child)
      }
    }
    return result
  }
  while !app.isTerminated && kill(pid, 0) == 0 {
    let windows = attribute(target, kAXWindowsAttribute) as? [AXUIElement] ?? []
    for window in windows {
      // NSAlert attached to the installed BrowserWindow is an AXSheet.
      for sheet in controls(window) where attribute(sheet, kAXRoleAttribute) as? String == kAXSheetRole {
        let items = controls(sheet)
        guard items.contains(where: { attribute($0, kAXValueAttribute) as? String == message }) else { continue }
        if let action = items.first(where: {
          attribute($0, kAXRoleAttribute) as? String == kAXButtonRole &&
          attribute($0, kAXTitleAttribute) as? String == button
        }), AXUIElementPerformAction(action, kAXPressAction as CFString) == .success { exit(0) }
      }
    }
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.25))
  }
  exit(4)
}
if CommandLine.arguments[3] == "Close" {
  // Progress on stderr shows whether a timeout was the quit request or the app.
  FileHandle.standardError.write("sending quit request\n".data(using: .utf8)!)
  let sent = app.terminate()
  FileHandle.standardError.write("quit request returned \(sent)\n".data(using: .utf8)!)
  exit(sent ? 0 : 2)
}
guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                                kCGNullWindowID) as? [[String: Any]],
      windows.contains(where: {
        ($0[kCGWindowOwnerPID as String] as? Int32) == pid &&
        ($0[kCGWindowLayer as String] as? Int) == 0
      }) else { exit(1) }
