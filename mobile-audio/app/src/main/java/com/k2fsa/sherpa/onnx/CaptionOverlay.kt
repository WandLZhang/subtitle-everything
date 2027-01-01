package com.k2fsa.sherpa.onnx

import android.content.Context
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.text.Spannable
import android.text.SpannableString
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextPaint
import android.text.TextUtils
import android.text.method.LinkMovementMethod
import android.text.style.ClickableSpan
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import android.util.Log
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException

/** ScrollView capped at a fraction of live screen height and parent heightSpec. */
private class MaxHeightScrollView(context: Context, private val maxFraction: Float) : ScrollView(context) {
    override fun onMeasure(widthSpec: Int, heightSpec: Int) {
        val fracPx = (resources.displayMetrics.heightPixels * maxFraction).toInt().coerceAtLeast(1)
        val mode = MeasureSpec.getMode(heightSpec)
        val capped = if (mode == MeasureSpec.AT_MOST || mode == MeasureSpec.EXACTLY) {
            minOf(fracPx, MeasureSpec.getSize(heightSpec))
        } else {
            fracPx
        }
        super.onMeasure(widthSpec, MeasureSpec.makeMeasureSpec(capped, MeasureSpec.AT_MOST))
    }
}

/**
 * LinkMovementMethod asks the layout for getOffsetForHorizontal, which is an INSERTION POINT
 * between two characters, not the character you touched. Tapping the left half of a glyph returns
 * the offset before it — the end of the previous word — so the tap opened that word's neighbour.
 * CJK glyphs are wide, so this missed constantly.
 *
 * Pick the character whose own box contains the touch instead. Same fix dict-core.js `hitChar`
 * already carries on the browser side.
 */
private object WordTapMovementMethod : LinkMovementMethod() {
    override fun onTouchEvent(widget: TextView, buffer: Spannable, event: MotionEvent): Boolean {
        if (event.action != MotionEvent.ACTION_UP && event.action != MotionEvent.ACTION_DOWN) {
            return super.onTouchEvent(widget, buffer, event)
        }
        val layout = widget.layout ?: return super.onTouchEvent(widget, buffer, event)
        val x = event.x - widget.totalPaddingLeft + widget.scrollX
        val y = event.y - widget.totalPaddingTop + widget.scrollY
        val line = layout.getLineForVertical(y.toInt())

        // Ignore taps past the end of the rendered text on this line, which would otherwise
        // always resolve to the last word.
        if (x < layout.getLineLeft(line) || x > layout.getLineRight(line)) return true

        val caret = layout.getOffsetForHorizontal(line, x)
        val end = layout.getLineEnd(line)
        var hit = caret
        for (i in intArrayOf(caret - 1, caret)) {
            if (i < layout.getLineStart(line) || i >= end) continue
            if (x >= layout.getPrimaryHorizontal(i) && x <= layout.getPrimaryHorizontal(i + 1)) {
                hit = i
                break
            }
        }
        if (hit >= end) hit = end - 1
        if (hit < 0) return true

        val links = buffer.getSpans(hit, hit + 1, ClickableSpan::class.java)
        if (links.isEmpty()) return true
        if (event.action == MotionEvent.ACTION_UP) links[0].onClick(widget)
        return true
    }
}

/**
 * Floating, draggable caption window styled like Live Transcribe: one continuous, uniform
 * stream of the whole session's lines, the live (streaming) line at the bottom, overflow
 * scrolling up (auto-follow unless you scroll up to read back). Every Chinese word is tappable
 * for a reading + definition popup. English lines are the one intentional style break.
 */
class CaptionOverlay(private val ctx: Context) {
    private val wm = ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    private val main = Handler(Looper.getMainLooper())

    private lateinit var root: LinearLayout
    private lateinit var handle: TextView
    private lateinit var scroll: MaxHeightScrollView
    private lateinit var container: LinearLayout
    private lateinit var popupCard: LinearLayout
    private lateinit var popupBodyScroll: MaxHeightScrollView
    private lateinit var popupBody: TextView
    private lateinit var nearBox: LinearLayout
    private lateinit var popupFooter: LinearLayout
    private lateinit var saveBtn: TextView
    private lateinit var params: WindowManager.LayoutParams
    private var shown = false
    private var saveExec: ExecutorService? = null

    private val saveController = PopupSaveController(
        dispatch = { req, cb ->
            val exec = saveExec
            if (exec == null || exec.isShutdown) {
                main.post { cb(ConvoLiveClient.SaveResult.Error("Overlay closed")) }
                return@PopupSaveController
            }
            val url = Prefs.convoUrl(ctx)
            val token = Prefs.convoToken(ctx)
            try {
                exec.execute {
                    val res = ConvoLiveClient.save(
                        url = url,
                        token = token,
                        req = req,
                        log = { msg -> Log.i("mobile-audio", msg) },
                    )
                    main.post { cb(res) }
                }
            } catch (_: RejectedExecutionException) {
                main.post { cb(ConvoLiveClient.SaveResult.Error("Overlay closed")) }
            }
        },
        onState = { state -> renderSaveState(state) },
    )

    @Volatile private var reading = "jyut"
    @Volatile private var lang = "yue"
    private var seq = 0
    private var autoScroll = true
    private var currentZh: TextView? = null

    private class CLine(val zh: TextView, var en: TextView?)
    private val committed = HashMap<Int, CLine>()
    private val maxLines = 240

    private val zhColor = Color.parseColor("#DCEBF5")
    private val zhSize = 20f
    private val enColor = Color.parseColor("#FFD479")

    // JMdict is thin on grammatical particles, so gloss the common ones ourselves.
    private val particleGloss = mapOf(
        "は" to "topic marker — “as for …”", "が" to "subject marker", "を" to "direct object",
        "に" to "to / at / in (target, time, place)", "で" to "at / by / with (place, means)",
        "へ" to "to (direction)", "と" to "and / with / that (quote)",
        "の" to "of / ’s (possessive); nominalizer", "も" to "also / too / even",
        "か" to "question marker", "ね" to "right? / you know", "よ" to "emphasis (I tell you)",
        "から" to "from / because", "まで" to "until / as far as", "より" to "than / from",
        "や" to "and (among others)", "って" to "casual: quotative / topic “as for”",
        "けど" to "but / though", "のに" to "even though", "ので" to "because",
        "し" to "and (listing reasons)", "だけ" to "only / just", "しか" to "only (with negative)",
        "でも" to "even / … or something", "ばかり" to "only / just", "くらい" to "about / to the extent",
        "ぐらい" to "about / to the extent", "など" to "etc.", "な" to "don’t (prohibition) / emphasis",
        "ぞ" to "emphasis (masculine)", "ぜ" to "emphasis (masculine)", "わ" to "emphasis (soft)",
        "さ" to "you know", "かな" to "I wonder"
    )

    fun setReading(r: String) { reading = r }
    fun setLang(l: String) { lang = l }

    private fun dp(v: Int): Int = (v * ctx.resources.displayMetrics.density).toInt()

    private fun roundedBg(colorHex: String, radiusDp: Float): GradientDrawable =
        GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = radiusDp * ctx.resources.displayMetrics.density
            setColor(Color.parseColor(colorHex))
        }

    fun show() {
        if (shown) return
        saveExec = Executors.newCachedThreadPool { r ->
            Thread(r, "convo-save").apply { isDaemon = true }
        }
        root = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#CC000000"))
            setPadding(28, 10, 28, 16)
        }
        handle = TextView(ctx).apply {
            text = "⠿  Subtitle Everything  ·  drag"
            textSize = 11f
            setTextColor(Color.parseColor("#9AA0A6"))
            setPadding(0, 0, 0, 6)
        }
        scroll = MaxHeightScrollView(ctx, 0.36f).apply { isVerticalScrollBarEnabled = true }
        container = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        scroll.addView(container)

        popupBody = TextView(ctx).apply {
            textSize = 15f
            setTextColor(Color.WHITE)
        }
        popupBodyScroll = MaxHeightScrollView(ctx, 0.20f).apply {
            isVerticalScrollBarEnabled = true
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            addView(popupBody)
        }
        val closeBtn = TextView(ctx).apply {
            text = "×"
            textSize = 20f
            setTextColor(Color.parseColor("#9AA0A6"))
            setPadding(dp(14), dp(2), dp(4), dp(8))
            setOnClickListener { hidePopup() }
        }
        val topRow = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.TOP
            addView(popupBodyScroll)
            addView(closeBtn)
        }
        nearBox = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            background = roundedBg("#1AFFD479", 9f)
            setPadding(dp(10), dp(8), dp(10), dp(8))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply { topMargin = dp(8) }
            visibility = View.GONE
        }
        saveBtn = TextView(ctx).apply {
            textSize = 13f
            setTypeface(null, Typeface.BOLD)
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            setPadding(dp(14), dp(7), dp(14), dp(7))
            setOnClickListener { saveController.onPrimaryTap() }
        }
        popupFooter = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL or Gravity.END
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply { topMargin = dp(8) }
            addView(saveBtn)
            visibility = View.GONE
        }
        popupCard = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            background = roundedBg("#F21A1C22", 12f)
            setPadding(dp(12), dp(10), dp(12), dp(10))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply { topMargin = dp(8) }
            addView(topRow)
            addView(nearBox)
            addView(popupFooter)
            visibility = View.GONE
        }
        root.addView(handle)
        root.addView(scroll)
        root.addView(popupCard)

        scroll.setOnScrollChangeListener { _, _, y, _, _ ->
            autoScroll = y + scroll.height >= container.height - 12
        }

        params = WindowManager.LayoutParams(
            (ctx.resources.displayMetrics.widthPixels * 0.94).toInt(),
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT
        ).apply { gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL; y = 140 }
        enableDrag()
        wm.addView(root, params)
        shown = true
        currentZh = makeZh().also { container.addView(it) }
    }

    private fun enableDrag() {
        var ix = 0; var iy = 0; var dx = 0f; var dy = 0f
        handle.setOnTouchListener { _, e ->
            when (e.action) {
                MotionEvent.ACTION_DOWN -> { ix = params.x; iy = params.y; dx = e.rawX; dy = e.rawY; true }
                MotionEvent.ACTION_MOVE -> {
                    params.x = ix + (e.rawX - dx).toInt()
                    params.y = iy - (e.rawY - dy).toInt()
                    if (shown) wm.updateViewLayout(root, params)
                    true
                }
                else -> false
            }
        }
    }

    private fun makeZh(): TextView = TextView(ctx).apply {
        textSize = zhSize
        setTextColor(zhColor)
        movementMethod = WordTapMovementMethod
        setPadding(0, 4, 0, 0)
    }

    private fun makeEn(): TextView = TextView(ctx).apply {
        textSize = 15f
        setTextColor(enColor)
    }

    /** Live update of the streaming line. */
    fun partial(zh: String) = main.post {
        if (!shown) return@post
        val c = currentZh ?: makeZh().also { currentZh = it; container.addView(it) }
        c.text = buildSpannable(zh)
        scrollDown()
    }

    /** Finalize the streaming line and start a new one. Returns an id to attach English. */
    fun commit(zh: String): Int {
        val id = ++seq
        main.post {
            if (!shown) return@post
            val zv = currentZh ?: makeZh().also { container.addView(it) }
            zv.text = buildSpannable(zh)
            committed[id] = CLine(zv, null)
            currentZh = makeZh().also { container.addView(it) }
            prune()
            scrollDown()
        }
        return id
    }

    fun setEnglish(id: Int, en: String) = main.post {
        if (!shown) return@post
        val cl = committed[id] ?: return@post
        val idx = container.indexOfChild(cl.zh)
        if (idx < 0) return@post
        var ev = cl.en
        if (ev == null) { ev = makeEn(); container.addView(ev, idx + 1); cl.en = ev }
        ev.text = en
        scrollDown()
    }

    fun message(msg: String) = main.post {
        if (!shown) return@post
        container.removeAllViews(); committed.clear()
        currentZh = makeZh().also { it.text = msg; container.addView(it) }
    }

    fun hide() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            main.post { hide() }
            return
        }
        saveController.dismiss()
        saveExec?.shutdownNow()
        saveExec = null
        if (shown) { try { wm.removeView(root) } catch (e: Exception) {}; shown = false }
    }

    private fun hidePopup() {
        saveController.dismiss()
        if (shown) popupCard.visibility = View.GONE
    }

    private fun englishFor(zhView: View): String =
        committed.values.firstOrNull { it.zh === zhView }?.en?.text?.toString()?.trim().orEmpty()

    private fun renderSaveState(state: PopupSaveController.UiState) {
        if (!shown) return
        if (!state.visible) {
            popupFooter.visibility = View.GONE
            nearBox.visibility = View.GONE
            return
        }
        popupFooter.visibility = View.VISIBLE
        saveBtn.text = state.buttonLabel
        saveBtn.isEnabled = !state.busy
        val (bgHex, fgHex) = when (state.tone) {
            PopupSaveController.Tone.OK -> "#336CD07F" to "#6CD07F"
            PopupSaveController.Tone.WARN -> "#38FFD479" to "#FFD479"
            PopupSaveController.Tone.ERR -> "#33F2807A" to "#F2807A"
            PopupSaveController.Tone.IDLE -> "#2E7FD7FF" to "#7FD7FF"
        }
        saveBtn.background = roundedBg(bgHex, 999f)
        saveBtn.setTextColor(Color.parseColor(fgHex))

        nearBox.removeAllViews()
        if (state.matches.isEmpty()) {
            nearBox.visibility = View.GONE
            return
        }
        nearBox.visibility = View.VISIBLE
        nearBox.addView(TextView(ctx).apply {
            text = "Close match in Convo Live"
            textSize = 11.5f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Color.parseColor("#FFD479"))
            setPadding(0, 0, 0, dp(4))
        })
        for (hit in state.matches) {
            val row = LinearLayout(ctx).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(0, dp(3), 0, dp(3))
            }
            val info = SpannableStringBuilder().apply {
                val ws = length
                append(hit.simplified)
                setSpan(StyleSpan(Typeface.BOLD), ws, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                setSpan(ForegroundColorSpan(Color.parseColor("#E8EAED")), ws, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                if (hit.reason.isNotBlank()) {
                    val rs = length
                    append(" · ").append(hit.reason)
                    setSpan(ForegroundColorSpan(Color.parseColor("#9AA0A6")), rs, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                }
            }
            val infoView = TextView(ctx).apply {
                text = info
                textSize = 13f
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                    .apply { marginEnd = dp(8) }
            }
            val useBtn = TextView(ctx).apply {
                text = "Use"
                textSize = 12f
                setTypeface(null, Typeface.BOLD)
                setTextColor(Color.parseColor("#7FD7FF"))
                background = roundedBg("#2E7FD7FF", 999f)
                setPadding(dp(12), dp(5), dp(12), dp(5))
                isEnabled = !state.busy
                setOnClickListener { saveController.onUseMatch(hit) }
            }
            row.addView(infoView)
            row.addView(useBtn)
            nearBox.addView(row)
        }
    }

    private fun prune() {
        while (container.childCount > maxLines) {
            val v = container.getChildAt(0)
            container.removeViewAt(0)
            val it = committed.entries.iterator()
            while (it.hasNext()) { val e = it.next(); if (e.value.zh === v || e.value.en === v) it.remove() }
        }
    }

    private fun scrollDown() {
        if (autoScroll) scroll.post { scroll.fullScroll(View.FOCUS_DOWN) }
    }

    // ---- word spans + popup ----
    private fun buildSpannable(text: String): CharSequence {
        val sb = SpannableString(text)
        var i = 0
        while (i < text.length) {
            val n = Dict.matchLen(text, i)
            if (n > 0) {
                val start = i; val end = i + n
                val word = text.substring(start, end)
                sb.setSpan(object : ClickableSpan() {
                    override fun onClick(w: View) {
                        val line = (w as? TextView)?.text?.toString()?.trim().orEmpty().ifBlank { text }
                        showPopup(word, sentence = line, translation = englishFor(w))
                    }
                    override fun updateDrawState(ds: TextPaint) { ds.isUnderlineText = false }
                }, start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                i = end
            } else i++
        }
        return sb
    }

    private fun toneColor(syllable: String): Int {
        val hex = when (syllable.trim().lastOrNull()) {
            '1' -> "#E15A5A"; '2' -> "#E6A13A"; '3' -> "#3FAE4F"
            '4' -> "#5A8FE1"; '5' -> "#B06FE0"; '6' -> "#9AA0A6"
            else -> "#C9CCD1"
        }
        return Color.parseColor(hex)
    }

    private fun showPopup(word: String, sentence: String, translation: String) {
        val entries = Dict.lookup(word)
        if (entries.isEmpty()) { hidePopup(); return }
        val sb = SpannableStringBuilder()
        val hs = sb.length
        sb.append(word)
        sb.setSpan(StyleSpan(Typeface.BOLD), hs, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        for (e in entries.take(4)) {
            sb.append("\n")
            if (lang == "ja") {
                val s = sb.length
                sb.append(e.r)
                sb.setSpan(ForegroundColorSpan(Color.parseColor("#C9CCD1")), s, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                sb.append("  ").append(e.defs.take(3).joinToString("; "))
                continue
            }
            // Want jyutping unless we're in pinyin mode / Mandarin. readingFor() falls back
            // per-character before ever showing the other language, and tells us which we got.
            val wantJyut = !(lang == "zh" || reading == "pinyin")
            val r = Dict.readingFor(word, e, wantJyut)
            // We got the other system iff wrongLang, so: shown-is-pinyin == (wantJyut == wrongLang)
            val shownIsPinyin = wantJyut == r.wrongLang
            // Pinyin shows tone marks (nǐ hǎo); jyutping keeps digits (that's its standard).
            // Colour comes from the RAW syllable — accenting removes the digit. syllables() also
            // cuts the glued ones (yi1ju4) so each gets its own mark and colour.
            for (syl in Pinyin.syllables(r.text)) {
                if (syl.isBlank()) continue
                val s = sb.length
                sb.append(if (shownIsPinyin) Pinyin.accent(syl) else syl)
                sb.setSpan(ForegroundColorSpan(toneColor(syl)), s, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                sb.append(" ")
            }
            if (r.wrongLang && r.text.isNotBlank()) {
                val s = sb.length
                sb.append(if (wantJyut) "(pinyin — no jyutping)" else "(jyutping — no pinyin)")
                sb.setSpan(ForegroundColorSpan(Color.parseColor("#7B8087")), s, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                sb.append(" ")
            }
            sb.append("  ").append(e.defs.take(3).joinToString("; "))
        }
        popupBody.text = sb
        popupBodyScroll.scrollTo(0, 0)
        saveController.open(PopupSaveController.PopupItem(word, lang, sentence, translation))
        popupCard.visibility = View.VISIBLE
    }

    // ---- Japanese: kuromoji pre-segmented rendering ----
    fun partialSegs(segs: List<JaAnalyzer.Seg>) = main.post {
        if (!shown) return@post
        val c = currentZh ?: makeZh().also { currentZh = it; container.addView(it) }
        c.text = buildSpannableJa(segs)
        scrollDown()
    }

    fun commitSegs(segs: List<JaAnalyzer.Seg>): Int {
        val id = ++seq
        main.post {
            if (!shown) return@post
            val zv = currentZh ?: makeZh().also { container.addView(it) }
            zv.text = buildSpannableJa(segs)
            committed[id] = CLine(zv, null)
            currentZh = makeZh().also { container.addView(it) }
            prune()
            scrollDown()
        }
        return id
    }

    private fun buildSpannableJa(segs: List<JaAnalyzer.Seg>): CharSequence {
        val sb = SpannableStringBuilder()
        for (seg in segs) {
            val start = sb.length
            sb.append(seg.text)
            sb.setSpan(ForegroundColorSpan(seg.color), start, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            if (seg.base.isNotBlank() && seg.pos.isNotBlank() && seg.pos != "filler") {
                sb.setSpan(object : ClickableSpan() {
                    override fun onClick(w: View) = showJaPopup(seg)
                    override fun updateDrawState(ds: TextPaint) { ds.isUnderlineText = false; ds.color = seg.color }
                }, start, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            }
        }
        return sb
    }

    private fun showJaPopup(seg: JaAnalyzer.Seg) {
        val entries = Dict.lookup(seg.base)
        val pg = if (seg.pos == "particle") (particleGloss[seg.base] ?: particleGloss[seg.text]) else null
        val sb = SpannableStringBuilder()
        val hs = sb.length
        sb.append(seg.base)
        sb.setSpan(StyleSpan(Typeface.BOLD), hs, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        val meta = listOf(seg.pos, seg.form).filter { it.isNotBlank() }.joinToString(" · ")
        if (meta.isNotBlank()) {
            sb.append("   ")
            val m = sb.length
            sb.append(meta)
            sb.setSpan(ForegroundColorSpan(Color.parseColor("#9AA0A6")), m, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        if (pg != null) {
            sb.append("\n")
            val g = sb.length
            sb.append(pg)
            sb.setSpan(ForegroundColorSpan(Color.parseColor("#C9CCD1")), g, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        for (e in entries.take(4)) {
            sb.append("\n")
            if (e.r.isNotBlank()) {
                val rs = sb.length
                sb.append(e.r)
                sb.setSpan(ForegroundColorSpan(Color.parseColor("#C9CCD1")), rs, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                sb.append("  ")
            }
            sb.append(e.defs.take(3).joinToString("; "))
        }
        if (entries.isEmpty() && pg == null) sb.append("\n(no dictionary entry)")
        popupBody.text = sb
        popupBodyScroll.scrollTo(0, 0)
        saveController.open(PopupSaveController.PopupItem(seg.base, "ja", "", ""))
        popupCard.visibility = View.VISIBLE
    }
}
