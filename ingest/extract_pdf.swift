import Foundation
import PDFKit

// Usage: swift extract_pdf.swift <pdf_dir> <output_jsonl>
guard CommandLine.arguments.count >= 3 else {
    fputs("Usage: extract_pdf.swift <pdf_dir> <output_jsonl>\n", stderr)
    exit(1)
}

let pdfDir = CommandLine.arguments[1]
let outPath = CommandLine.arguments[2]
let fm = FileManager.default

guard let items = try? fm.contentsOfDirectory(atPath: pdfDir) else {
    fputs("Cannot list directory: \(pdfDir)\n", stderr)
    exit(1)
}

let pdfFiles = items.filter { $0.lowercased().hasSuffix(".pdf") }.sorted()
fputs("Found \(pdfFiles.count) PDF files\n", stderr)

struct PageRecord: Codable {
    let file_name: String
    let file_page: Int
    let text: String
}

let lock = NSLock()
var allByFile = Array<[PageRecord]>(repeating: [], count: pdfFiles.count)
var processedFiles = 0

DispatchQueue.concurrentPerform(iterations: pdfFiles.count) { idx in
    let fileName = pdfFiles[idx]
    let fullPath = (pdfDir as NSString).appendingPathComponent(fileName)
    let url = URL(fileURLWithPath: fullPath)
    var records: [PageRecord] = []
    if let doc = PDFDocument(url: url) {
        let count = doc.pageCount
        records.reserveCapacity(count)
        for p in 0..<count {
            let raw = doc.page(at: p)?.string ?? ""
            let cleaned = raw
                .replacingOccurrences(of: "\r\n", with: "\n")
                .replacingOccurrences(of: "\r", with: "\n")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            records.append(PageRecord(file_name: fileName, file_page: p + 1, text: cleaned))
        }
    }
    lock.lock()
    allByFile[idx] = records
    processedFiles += 1
    if processedFiles % 10 == 0 || processedFiles == pdfFiles.count {
        fputs("Extracted \(processedFiles)/\(pdfFiles.count) files\n", stderr)
    }
    lock.unlock()
}

let encoder = JSONEncoder()
fm.createFile(atPath: outPath, contents: nil)
guard let fh = FileHandle(forWritingAtPath: outPath) else {
    fputs("Cannot open output file: \(outPath)\n", stderr)
    exit(1)
}
let newline = Data([0x0A])
var totalPages = 0
for fileRecords in allByFile {
    for rec in fileRecords {
        if let data = try? encoder.encode(rec) {
            fh.write(data)
            fh.write(newline)
            totalPages += 1
        }
    }
}
fh.closeFile()
fputs("Done. Total pages extracted: \(totalPages)\n", stderr)
