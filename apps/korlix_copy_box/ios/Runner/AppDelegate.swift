import CoreText
import Flutter
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    guard let registrar = engineBridge.pluginRegistry.registrar(forPlugin: "CopyBoxDocumentPDF") else { return }
    let channel = FlutterMethodChannel(name: "com.korlixdeveloper.copybox/document_pdf", binaryMessenger: registrar.messenger())
    channel.setMethodCallHandler { call, result in
      guard call.method == "render" else { result(FlutterMethodNotImplemented); return }
      guard let args = call.arguments as? [String: Any], let title = args["title"] as? String,
            let sections = args["sections"] as? [[String: String]], !sections.isEmpty else {
        result(FlutterError(code: "invalid_document", message: "The document requires at least one section.", details: nil)); return
      }
      DispatchQueue.global(qos: .userInitiated).async {
        let data = CopyBoxDocumentPDF.render(title: title, sections: sections)
        DispatchQueue.main.async {
          if let data = data { result(FlutterStandardTypedData(bytes: data)) }
          else { result(FlutterError(code: "layout", message: "The document could not be paginated.", details: nil)) }
        }
      }
    }
  }
}

enum CopyBoxDocumentPDF {
  // Core Text uses system font fallback and real text runs for search, selection
  // and non-Latin scripts. Each page resumes at the next fully laid-out range.
  static func render(title: String, sections: [[String: String]]) -> Data? {
    let page = CGRect(x: 0, y: 0, width: 612, height: 792)
    let text = NSMutableAttributedString(string: "")
    func append(_ string: String, size: CGFloat, weight: UIFont.Weight, after: CGFloat) {
      guard !string.isEmpty else { return }
      let p = NSMutableParagraphStyle()
      p.paragraphSpacing = after
      p.lineSpacing = 2
      text.append(NSAttributedString(string: string + "\n", attributes: [
        .font: UIFont.systemFont(ofSize: size, weight: weight), .paragraphStyle: p, .foregroundColor: UIColor.black
      ]))
    }
    append(title, size: 23, weight: .bold, after: 14)
    for section in sections {
      append(section["title"] ?? "", size: 15, weight: .semibold, after: 4)
      append(section["body"] ?? "", size: 12, weight: .regular, after: 12)
    }
    let framesetter = CTFramesetterCreateWithAttributedString(text)
    let path = CGPath(rect: CGRect(x: 48, y: 57, width: 516, height: 687), transform: nil)
    let format = UIGraphicsPDFRendererFormat()
    format.documentInfo = [kCGPDFContextTitle as String: title]
    var offset = 0
    let data = UIGraphicsPDFRenderer(bounds: page, format: format).pdfData { renderer in
      var pageNumber = 0
      while offset < text.length {
        let frame = CTFramesetterCreateFrame(framesetter, CFRange(location: offset, length: 0), path, nil)
        let count = CTFrameGetVisibleStringRange(frame).length
        guard count > 0 else { return }
        renderer.beginPage()
        let ctx = renderer.cgContext
        ctx.saveGState()
        ctx.translateBy(x: 0, y: page.height)
        ctx.scaleBy(x: 1, y: -1)
        ctx.textMatrix = .identity
        CTFrameDraw(frame, ctx)
        ctx.restoreGState()
        pageNumber += 1
        ("\(pageNumber)" as NSString).draw(at: CGPoint(x: 48, y: 753), withAttributes: [.font: UIFont.systemFont(ofSize: 9), .foregroundColor: UIColor.darkGray])
        offset += count
      }
    }
    return offset == text.length ? data : nil
  }
}
