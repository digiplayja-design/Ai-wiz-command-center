package com.korlixdeveloper.copybox

import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.StaticLayout
import android.text.TextPaint
import android.text.style.AbsoluteSizeSpan
import android.text.style.StyleSpan
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.ByteArrayOutputStream

class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val messenger = flutterEngine.dartExecutor.binaryMessenger
        MethodChannel(messenger, "com.korlixdeveloper.copybox/document_pdf",
            io.flutter.plugin.common.StandardMethodCodec.INSTANCE, messenger.makeBackgroundTaskQueue()
        ).setMethodCallHandler { call, result ->
            if (call.method != "render") { result.notImplemented(); return@setMethodCallHandler }
            val title = call.argument<String>("title")
            val sections = call.argument<List<Map<String, String>>>("sections")
            if (title == null || sections.isNullOrEmpty()) {
                result.error("invalid_document", "The document requires at least one section.", null)
                return@setMethodCallHandler
            }
            try { result.success(renderDocument(title, sections)) }
            catch (e: Exception) { result.error("layout", "The document could not be paginated.", null) }
        }
    }
}

private fun renderDocument(title: String, sections: List<Map<String, String>>): ByteArray {
    val content = SpannableStringBuilder()
    fun appendHeading(value: String, size: Int) {
        if (value.isEmpty()) return
        val start = content.length
        content.append(value).append('\n')
        content.setSpan(AbsoluteSizeSpan(size), start, content.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        content.setSpan(StyleSpan(Typeface.BOLD), start, content.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
    appendHeading(title, 23)
    for (section in sections) {
        content.append('\n')
        appendHeading(section["title"].orEmpty(), 15)
        content.append(section["body"].orEmpty()).append('\n')
    }
    val ink = TextPaint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply { textSize = 12f }
    val layout = StaticLayout.Builder.obtain(content, 0, content.length, ink, 516)
        .setAlignment(Layout.Alignment.ALIGN_NORMAL).setIncludePad(false).setLineSpacing(2f, 1f).build()
    val footer = TextPaint(ink).apply { textSize = 9f }
    val document = PdfDocument()
    try {
        var firstLine = 0
        var pageNumber = 1
        while (firstLine < layout.lineCount) {
            val firstTop = layout.getLineTop(firstLine)
            var end = firstLine + 1
            while (end < layout.lineCount && layout.getLineBottom(end) - firstTop <= 687) end++
            val page = document.startPage(PdfDocument.PageInfo.Builder(612, 792, pageNumber).create())
            try {
                val canvas = page.canvas
                canvas.save()
                canvas.translate(48f, 48f)
                canvas.clipRect(0f, 0f, 516f, (layout.getLineBottom(end - 1) - firstTop).toFloat())
                canvas.translate(0f, -firstTop.toFloat())
                layout.draw(canvas)
                canvas.restore()
                canvas.drawText(pageNumber.toString(), 48f, 762f, footer)
            } finally {
                document.finishPage(page)
            }
            firstLine = end
            pageNumber++
        }
        val output = ByteArrayOutputStream()
        document.writeTo(output)
        return output.toByteArray()
    } finally {
        document.close()
    }
}
