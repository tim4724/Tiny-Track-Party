package games.paperballoon.tinytrack

import android.content.Context
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.view.View

/**
 * The name tags over every other player's car in each cell: the Android half
 * of the web's `Stage._paintNameTags` and its `.name-tag` CSS, and the twin of
 * tvOS's `NameTags.swift`, method for method.
 *
 * **THE ONE HUD ELEMENT PLACED PER FRAME, AND WHY IT IS NOT COMPOSE.** A tag
 * rides a moving car, so it moves on every presented frame, and Compose shares
 * this thread with the renderer: a recomposition that reaches layout costs tens
 * of ms on the box (`shells/androidtv/CLAUDE.md`). This is a plain View for the
 * reason [PerfOverlayView] is one. WHERE each tag goes is C++'s
 * (`ttp_display_name_tags_placed`, read by [DisplayHost] right after the frame it
 * describes); this decides nothing.
 *
 * **A TAG IS DRAWN ONCE, NOT PER FRAME.** Each car's badge (the HUD plate's look,
 * smaller) and its livery's pointer are pictures ([PitRaster]), and a frame only
 * draws those through a matrix. They are two because the badge slides sideways in a
 * crowd or at a cell's edge and the pointer stays on the car. No text is shaped and
 * nothing is allocated on the frame path. The web's drop shadow is left out here.
 *
 * Sits UNDER the ComposeView, so the cell chips and cards paint over a tag that
 * drifts beneath them, as on the web.
 *
 * **WHAT IT COSTS.** Anything in the app window that changes every frame makes
 * HWUI render a window frame every vsync on the same GPU as the race. That
 * used to be visible in a 4-cell worst second; since the window clears only
 * what it drew (GameWindow.kt) and the race HUD's groups are retained, the
 * tags on or off measure the SAME race (docs/perf/androidtv-frame-map.md,
 * 2026-10-14: 605 vs 24 window frames per 10 s, no change in GPU time or
 * skips). The tags move on EVERY presented frame (user decision: a tag
 * updating at a different rate from the car under it reads as broken).
 * Measured and rejected as no cheaper or worse: one child View per tag (a
 * window frame at all is the cost, not its size), a translucent SurfaceView
 * of its own (this box's composer overlays only two app layers — a third
 * sends it AND the window to GPU composition, re-measured 2026-10-14), and
 * drawing the tags inside the Filament frame at native resolution (the
 * full-size present alone costs more than the whole window).
 * `debug.ttp.tags 0` ([PerfDebug]) turns them off for the A/B.
 */
class NameTagView(context: Context, maxPlayers: Int) : View(context) {

    /** One car's tag: its [badge], and the pointer every car of that livery shares. */
    private class Tag(val name: String, val colorIndex: Int, val badge: PitSprite, val pointer: PitSprite)

    /**
     * The most tags a frame can hold: one cell per player, each naming every
     * other player. `maxPlayers` is the protocol manifest's MAX_PLAYERS.
     */
    val maxTags = maxPlayers * (maxPlayers - 1)

    /** C++ writes into this directly ([DisplayHost]); [count] says how much of it is live. */
    val tags = FloatArray(maxTags * TAG_STRIDE)
    private var count = 0

    /** Slot i's car id, latched per scene build by [DisplayHost]. */
    private var slots: List<EngineId> = emptyList()
    private var stickers = HashMap<EngineId, Tag>()
    private val pointers = HashMap<Int, PitSprite>()
    /** The slots' sticker sizes have moved since C++ was last told ([reportSizes]). */
    private var sizesDirty = true

    /** Authored pixels (1920 wide) to this window's physical pixels. */
    private val k = resources.displayMetrics.widthPixels / AUTHORED_WIDTH
    private val matrix = Matrix()
    private val paint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
    /** This frame's tag rects for [WindowErase], `l, t, r, b` each. */
    private val rects = IntArray(maxTags * 4)
    /** This frame's sticker per tag, looked up once for both passes. */
    private val found = arrayOfNulls<Tag>(maxTags)
    private val box = RectF()
    private val rounded = Rect()
    private val pointerRect = Rect()

    init {
        isFocusable = false
        setWillNotDraw(false)
    }

    /**
     * Who the field is: re-rasterizes only the stickers whose name or livery
     * moved, and drops the ones whose car left. Called whenever the scene's cars
     * change (a build, a rename), never per frame. Only a car with a cell can be
     * named, so a CPU car gets no sticker.
     */
    fun setField(cars: List<SceneCar>) {
        val next = HashMap<EngineId, Tag>(cars.size * 2)
        for (car in cars) {
            if (!car.cell) continue
            val have = stickers[car.id]
            next[car.id] = if (have != null && have.name == car.name && have.colorIndex == car.colorIndex) have
                else rasterize(car.name, car.colorIndex)
        }
        stickers = next
        sizesDirty = true
        invalidate()
    }

    /** The scene's slot order, off the built roster (`ttp_display_slot_ids_json`). */
    fun setSlots(ids: List<EngineId>) { slots = ids; sizesDirty = true }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        sizesDirty = true
        // A resized window gets new buffers, and nothing in them is tracked.
        WindowErase.changed()
    }

    /**
     * Hands each slot's sticker box to [report] as fractions of this view — the
     * size C++ measures a tag's cover against (`ttp_display_name_tag_size`) —
     * but only when a sticker, the slot order or the view moved. [DisplayHost]
     * makes the call, since nothing else here touches the ABI.
     */
    fun reportSizes(report: (slot: Int, w: Float, h: Float, lift: Float) -> Unit) {
        if (!sizesDirty || width == 0 || height == 0) return
        sizesDirty = false
        val w = width.toFloat()
        val h = height.toFloat()
        slots.forEachIndexed { slot, id ->
            val s = stickers[id] ?: return@forEachIndexed
            report(slot, s.badge.w * k / w, s.badge.h * k / h, LIFT * k / h)
        }
    }

    /** How many tags C++ just wrote into [tags]; 0 hides them all. */
    fun show(n: Int) {
        if (n == 0 && count == 0) return
        count = n
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        // Every tag's window rect first: the window clears under the tags before
        // any of them draws (GameWindow.kt).
        var n = 0
        for (i in 0 until count) {
            val s = slots.getOrNull(tags[i * TAG_STRIDE + 1].toInt())?.let { stickers[it] }
            found[i] = s
            if (s == null) continue
            placeBadge(i, s)
            box.set(0f, 0f, s.badge.bitmap.width.toFloat(), s.badge.bitmap.height.toFloat())
            matrix.mapRect(box)
            box.roundOut(rounded)
            placePointer(i, s)
            box.set(0f, 0f, s.pointer.bitmap.width.toFloat(), s.pointer.bitmap.height.toFloat())
            matrix.mapRect(box)
            box.roundOut(pointerRect)
            rounded.union(pointerRect)
            rects[n * 4] = rounded.left
            rects[n * 4 + 1] = rounded.top
            rects[n * 4 + 2] = rounded.right
            rects[n * 4 + 3] = rounded.bottom
            n++
        }
        WindowErase.clear(canvas, rects, n)
        for (i in 0 until count) {
            val s = found[i] ?: continue
            paint.alpha = (tags[i * TAG_STRIDE + 5] * 255f).toInt().coerceIn(0, 255)
            placePointer(i, s)
            canvas.drawBitmap(s.pointer.bitmap, matrix, paint)
            placeBadge(i, s)
            canvas.drawBitmap(s.badge.bitmap, matrix, paint)
        }
    }

    /** The badge's bottom edge stands [LIFT] above the anchor, slid by C++'s shift. */
    private fun placeBadge(i: Int, s: Tag) =
        place(i, s.badge, s.badge.h + LIFT, tags[i * TAG_STRIDE + 6] * width)

    private fun placePointer(i: Int, s: Tag) = place(i, s.pointer, TUCK + LIFT, 0f)

    /**
     * Puts tag [i]'s [sprite] in [matrix]: the middle of its box over the anchor and
     * [above] authored px of it above, all scaled, then [slide] device px sideways.
     */
    private fun place(i: Int, sprite: PitSprite, above: Float, slide: Float) {
        val o = i * TAG_STRIDE
        val scale = tags[o + 4]
        matrix.setTranslate(-(sprite.insetX + sprite.w * k / 2), -(sprite.insetY + above * k))
        matrix.postScale(scale, scale)
        matrix.postTranslate(tags[o + 2] * width + slide, tags[o + 3] * height)
    }

    private fun rasterize(name: String, colorIndex: Int) = Tag(name, colorIndex,
        PitRaster.driverChip(name.ifEmpty { Copy.racer }, colorIndex, 27.07f, padX = 14.35f, padY = 7.58f,
            radius = 11.9f, k, maxWidth = 297.8f),
        pointers.getOrPut(colorIndex) { pointer(colorIndex) })

    /** `.name-tag::after`, 14 wide and 7 tall, and [TUCK] more under the badge so no seam shows. */
    private fun pointer(colorIndex: Int) = PitRaster.sprite(14f, 7f + TUCK, k) {
        drawPath(Path().apply {
            lineTo(14f, 0f)
            lineTo(14f, TUCK)
            lineTo(7f, 7f + TUCK)
            lineTo(0f, TUCK)
            close()
        }, PitRaster.fill(Tokens.pit.tint("driverFill", colorIndex)))
    }

    private companion object {
        /** The badge's bottom edge above the anchor (`TAG_LIFT_EM`, 0.4em). */
        const val LIFT = 10.83f
        /** How far the pointer reaches up under the badge. */
        const val TUCK = 1f
        /** Floats per tag in `ttp_display_name_tags_placed`'s answer (`ttp_display.h`). */
        const val TAG_STRIDE = 7
    }
}
