import AppKit
import CoreGraphics
import Foundation

let pid = Int(CommandLine.arguments[1])!
let front = NSWorkspace.shared.frontmostApplication
let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
let windows = all.filter { $0["kCGWindowOwnerPID"] as? Int == pid && $0["kCGWindowLayer"] as? Int == 0 }
let info: [String: Any] = [
    "screenRecordingAllowed": CGPreflightScreenCaptureAccess(),
    "frontmostPID": front?.processIdentifier ?? 0,
    "bundleIdentifier": front?.bundleIdentifier ?? "",
    "applicationName": front?.localizedName ?? "",
    "windows": windows
]
let data = try JSONSerialization.data(withJSONObject: info, options: [.sortedKeys])
print(String(decoding: data, as: UTF8.self))
