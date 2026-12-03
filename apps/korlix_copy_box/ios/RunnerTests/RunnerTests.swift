import PDFKit
import XCTest
@testable import Runner

final class RunnerTests: XCTestCase {
  func testDocumentKeepsBothEndsOfLongSectionAndUnicodeText() throws {
    let repeated = String(repeating: "Section text on multiple lines.\n", count: 160)
    let bytes = try XCTUnwrap(CopyBoxDocumentPDF.render(title: "Project brief", sections: [
      ["title": "Résumé", "body": "FIRST-MARKER\n" + repeated],
      ["title": "Final section", "body": "LAST-MARKER"]
    ]))
    let document = try XCTUnwrap(PDFDocument(data: bytes))
    XCTAssertGreaterThan(document.pageCount, 1)
    let text = try XCTUnwrap(document.string)
    let start = try XCTUnwrap(text.range(of: "FIRST-MARKER"))
    let end = try XCTUnwrap(text.range(of: "LAST-MARKER"))
    XCTAssertLessThan(start.lowerBound, end.lowerBound)
    XCTAssertTrue(text.contains("Résumé"))
  }
}
