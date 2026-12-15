# Custom loading sprite

Drop a **horizontal sprite sheet** here as `sprite.png` (all frames side by side, same size) and add
`sprite.json`:

```json
{ "frames": 8, "frameWidth": 64, "frameHeight": 64, "fps": 12, "scale": 1 }
```

Set "frames" to the number of frames (0 = use the built-in running book). It then plays while books are added and pages are prepared, in place of the built-in running book.
Use only artwork you have the right to use.
