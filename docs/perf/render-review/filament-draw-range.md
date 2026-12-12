# Reuse render primitives for draw range updates

When only the offset or count changes, `FRenderPrimitive::set()` can drop the last reference to a cached primitive and immediately recreate it. Acquiring the new reference first keeps the primitive alive.

The regression test covers indexed and non-indexed geometry.

Median time for 512 indexed range updates with a single owner, including one `flushAndWait()`.

| Device | Backend | Before | After |
|---|---|---:|---:|
| Fire TV Stick 4K | OpenGL ES | 1,838 µs | 106 µs |
| Google TV Streamer | Vulkan | 382 µs | 99 µs |
| Apple M1 Max | Metal | 75 µs | 57 µs |

GPT-6.3-Astra helped with the PR
