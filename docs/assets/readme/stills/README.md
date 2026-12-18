# OpenTV artwork · 图像来源

The *Last Ferry* title, boards and keyframes, the *Night Shift* and *Signal* studies, and six template covers were made with the built-in GPT Image tool. It did not expose a version identifier. The prompts below record the inputs. Images in the repository are WebP exports.

《末班渡轮》的片头、分镜、关键帧，《夜班》《信号》两幅概念图和六张模板封面，都由内置 GPT Image 工具生成。工具未提供版本号。下方保留英文原始提示词，仓库中的生成图为 WebP 格式。

- [Neon Rain](../../../../web/public/stills/neon-rain.webp) · A widescreen crop at 0.9 s from [the portrait MP4](../../../../examples/short-drama-neon-rain/final.mp4) / 竖屏成片 0.9 秒处横向裁切。
- [Cyber Chang’an](../../../../web/public/stills/cyber-changan.webp) · A frame at 6.5 s from [the MP4](../../../../examples/comic-drama-cyber-changan/final.mp4) / 成片 6.5 秒处截帧。
- [Cassette](../../../../examples/last-ferry/cassette.sculta) · An original Sculta prop, rendered for the insert / 为磁带特写编写的模型。
- [Sets](../../../../examples/sets/) · Direct renders of the five built-in Sculta presets / 五个内置布景的实际渲染图。

<a id="comparison"></a>

## Compare the same shot · 同镜头对比练习

Use the same text, aspect ratio and output size across three image nodes. Select one of these [presets](../../../../shared/model-presets.ts) per node if your provider offers it. Check pricing before running. These are suggested settings for a new comparison.

在三个图片节点中使用相同的文字、画幅和输出尺寸。根据服务商提供的[模型预设](../../../../shared/model-presets.ts)，为每个节点选择下列一种模型，运行前确认费用。下面是一组可自行尝试的对比设置。

- `openai/gpt-image-2.5-flare/text-to-image`
- `openai/gpt-image-2.6-flare/text-to-image`
- `openai/gpt-image-2.6-sunburst/text-to-image`

> A single red audio cassette on the wet pale steel deck of a passenger ferry. Two ivory reels, a blank paper label and one thin red stripe. The toe of a black boot enters the upper right of the frame. Overcast daylight, close insert, 35 mm film grain, 16:9. No lettering.

Compare the stripe, the spacing between the reels, the direction of the light and the size of the boot. Change just one detail for the next take.

先看红条、卷轴间距、光线方向和鞋尖大小。下一轮只改一个细节，观察画面变化。

## Generation prompts · 原始提示词

<details>
<summary>last-ferry.webp</summary>

[View image / 查看图片](last-ferry.webp)

Photorealistic-natural. Create a single very wide 2.35:1 landscape opening title frame from an original independent 1990s East Asian coastal mystery film. Full bleed. Camera on the outside deck of a moving passenger ferry. Right third: striking candid medium close-up of an adult East Asian woman in her thirties, weathered vermilion windbreaker, short windblown black bob partly across her face, turning to look left over her shoulder, quietly apprehensive. A sliver of worn white steel ferry wall and a porthole at far right. Behind her, deep petrol blue choppy open sea, a diagonal streak of white churned wake low in frame, misty green headlands and a pale slice of sky high on the horizon. Salt air, overcast daylight, fine grain, candid 35mm film texture, slight movement in the hair, expressive imperfect real skin, bold restrained colour. On the unbroken dark sea AT LEFT, typeset exactly “OpenTV” with that capitalization, large warm ivory heavy tightly kerned Swiss grotesk bold type, level and crisp, filling about 43 percent of frame width with 6 percent left margin and vertically centered. This is the only text. Make this feel like a real art-house film title, beautifully understated and arresting. Absolutely no other letters, small print, logos, UI, decorative elements, borders, gradients, light leaks or neon. No glam retouching, no glossy commercial look.

</details>

<details>
<summary>ferry-boards.webp</summary>

[View image / 查看图片](ferry-boards.webp)

Illustration-story. A horizontal extra wide 3:1 strip of exactly THREE equal-width rough film storyboard frames side by side in a single row, on warm off-white drawing paper. Graphite pencil outlines with confident energetic gestural marks, grey felt pen tonal blocks, a few tiny touches of vermilion pencil only on one coat and a matching prop. Narrow ivory gutters. Cropped close to the drawings. No lettering, text, arrows, symbols, UI, words, numbers or watermark anywhere. Sequence of the same coastal mystery film. LEFT FRAME: high wide establishing view of a single small white two-deck passenger ferry cutting diagonally across dark sea trailing a wake. MIDDLE FRAME: close detail insert from above of a small red rectangular cassette tape with two reels on wet white deck plates by a dark shoe. RIGHT FRAME: expressive close-up on deck of an adult East Asian woman, short black bob blown by wind, red windbreaker, looking left over her shoulder, behind her the sea and a distant headland. Drawn from life with economical strokes and lots of white space, real storyboard artist's quick working sketches, no photorealism, no finish or shading outside the panels.

</details>

<details>
<summary>night-shift.webp</summary>

[View image / 查看图片](night-shift.webp)

Photorealistic-natural, 16:9 landscape. Single extraordinary candid frame from a food documentary made in a cramped Hong Kong noodle shop before dawn. The entire foreground is a cook's forearm tipped forward with a single long-handled wire basket, thin glistening noodles and a few falling droplets against charcoal steam. Midground an older Cantonese cook in a worn ivory undershirt, face half-obscured by steam, absorbed in work. Cropped in movement, side view at counter height, unposed. Moss green tile and dull steel, one small red plastic bowl. Hard side light through one high window. Rich black shadows, true-to-life warm colour, pushed 16mm, fine grain, restrained halation, tactile and plausible. A documentary still, never a posed food photograph, no writing or logos, no letters, no framing or montage.

</details>

<details>
<summary>signal.webp</summary>

[View image / 查看图片](signal.webp)

Stylized-concept, 16:9 landscape, a single production still from a lovingly art-directed miniature 3D animation. A tiny miniature weather station clings to a tall dark basalt crag above a rolling sea of creamy white low clouds. One large weathered orange parabolic dish on a skeletal mast leaned to the left, one little mustard box-shaped maintenance truck and a diminutive lone figure in an orange coverall at the foot for scale. Concrete stairs descend diagonally from lower left. Clear quiet dusty cornflower blue sky, late afternoon raking sun, long precise shadows, tiny scuffs in model paint, chipped corners, matte painted plywood scenery and cotton wool fog. Shot on a miniature stage with a macro lens, subtle focus falloff. Graphic silhouette, beautifully handmade, adventurous and lonely. No text or markings, no type, no lettering or borders, no HUD, no neon or gloss.

</details>

<details>
<summary>crossing.webp</summary>

[View image / 查看图片](../../../../examples/last-ferry/crossing.webp) · References / 参考图 · [Storyboard](ferry-boards.webp) + [title frame](last-ferry.webp)

Use the left panel of the storyboard as framing reference, use the second reference only for its film stock and sea palette. Translate it into ONE live action 16:9 widescreen still, a helicopter establishing shot from a coastal mystery film in 1993. A solitary two-deck small white passenger ferry heads diagonally away to the right through the dark petrol-blue sea, curling white wake. Wet rocky island headland in mist on the horizon, heavily overcast light, air like salt, a melancholic stillness. Natural imperfections of a 35mm location film scan, fine visible film grain. No title, no text anywhere, no drawings, no markings, no borders. No montage or split frame.

</details>

<details>
<summary>tape.webp</summary>

[View image / 查看图片](../../../../examples/last-ferry/tape.webp) · References / 参考图 · [Sculta render](../../../../examples/last-ferry/cassette.png) + [storyboard](ferry-boards.webp)

Turn the red cassette in image 1, a simple 3D model, into a believable real old red audio cassette from the 1980s, preserving the two cream hubs, blank cream label with the red stripe and centre window, keep exact perspective. Stage this as the middle panel of the storyboard in image 2. A SINGLE horizontal 16:9 live-action movie frame, tight insert looking diagonally down at that cassette lying on a wet pale grey painted ferry deck beside an out of focus dark boot toe just entering at upper right. Cassette fills half the width. Drops of seawater bead on the old plastic, a corner of label is peeling, worn Philips screw heads, black tape visible, saltwater rivulets and reflections on chipped steel floor. Cool overcast natural light, delicate film grain from a 35mm 1990s thriller, no plastic CGI look, no borders, no lettering, no titles, no watermark or multi-panel layout.

</details>

<details>
<summary>turn.webp</summary>

[View image / 查看图片](../../../../examples/last-ferry/turn.webp) · References / 参考图 · [Title frame](last-ferry.webp)

Remove the title OpenTV entirely and reframe as a single 16:9 live action film still suitable for direct use as a shot. Keep the exact same woman, her face, details, windblown bob and red windbreaker, sea and weather, film grain and colours. Her face in the right third. No letters, text or watermark, no borders, no changes to her features.

</details>

<details>
<summary>xianxia-sword.webp</summary>

[View image / 查看图片](../../../../web/public/stills/xianxia-sword.webp)

An original painted widescreen frame of a Chinese fantasy motion comic. A tiny solitary immortal in a white robe with long ink-black hair seen from behind on a jagged dark mountain ledge on left third, facing billowing banks of pale celadon and white mist with just a single red lightning vein above the remote crags to the right. Strong negative space. Traditional Chinese brush-and-ink landscape meets a single flat hand painted animation cel, dry ragged brush marks, mineral pigments on visible rice paper, flat shapes, absolutely no gradients, no typography or seals, no borders or lettering. 16:9 landscape, full bleed.

</details>

<details>
<summary>twist-revenge.webp</summary>

[View image / 查看图片](../../../../web/public/stills/twist-revenge.webp)

16:9 landscape. Single live action still from a taut Hong Kong hotel drama in 1997. Confident East Asian woman in her early 40s with a blunt short haircut, beige trench coat over a black dress, faintly amused eyes, framed in medium close-up in a crowded gold hotel ballroom. She holds up a plain black hotel key card between finger and thumb near her chin. An out of focus black dinner jacket cuts into the left foreground. Cropped chandelier lights, wine red carpet, tungsten practicals, real guests looking on. Shot on Super 35, tactile grain, real pores, natural imperfect face, unstaged tension. No text, no logo, no graphic frame, no retouching.

</details>

<details>
<summary>digital-lipsync.webp</summary>

[View image / 查看图片](../../../../web/public/stills/digital-lipsync.webp)

Horizontal film still 16:9, full bleed. Natural on-camera interview with a personable East Asian male art director in his early forties wearing round glasses, slight stubble, dark blazer over ecru cotton T-shirt. He looks directly into the lens mid-sentence with a half smile, clear view of the lips. Intimate chest-up eye-level frame. Side-lit by an enormous soft daylight window out of frame. Softly defocused working design studio, paper maquettes and one cobalt blue book against a pale oak shelf. Editorial documentary photography with very natural colors, imperfect skin, minimal styling, unposed, no lettering, no logos, no mic in foreground, no graphics.

</details>

<details>
<summary>ab-compare.webp</summary>

[View image / 查看图片](../../../../web/public/stills/ab-compare.webp)

Full bleed 16:9 landscape, a single still photo. Knee-level dolly shot down a narrow rain soaked alley in Kowloon before dawn, captured on 35mm tungsten film, a bicycle leaning on a damp green shutter close on the left, a red plastic stool and open door off right. Heavy rain in a shaft of sodium light. Reflections from one amber window and distant electric cyan strip light, with wet pavement ripples in sharp focus. Black shadow, quiet and believable, unpolished urban texture, no CGI, no type or signage, no text, no people, no borders or split screen.

</details>

<details>
<summary>mecha-wasteland.webp</summary>

[View image / 查看图片](../../../../web/public/stills/mecha-wasteland.webp)

One widescreen 16:9 hand inked science fiction graphic novel panel, full bleed. An immense weatherbeaten crimson bipedal industrial walking machine with a squat cockpit and blue porthole trudges away from us through a burnt orange dust storm toward a colossal abandoned tower. Low angle, massive hydraulic feet kicking up curling clouds, evocative shapes, burnt orange, cream and deep navy palette, weathering, expressive fine pen hatching, flat gouache shadow shapes, analogue offset print texture. Exciting 1980s European comic book draftsmanship, not smooth digital painting, no weapons, no humans, no text, no borders, no markings or symbols.

</details>

<details>
<summary>midnight-call.webp</summary>

[View image / 查看图片](../../../../web/public/stills/midnight-call.webp)

A real looking 16:9 film still cropped from an original Japanese psychological thriller. Long shot inside an otherwise empty subway carriage after midnight. A lone adult East Asian woman with a dark ponytail in a cream cardigan sits in profile looking down at a lit mobile phone in her lap in the right third of frame. Face dimly illuminated by phone. Her reflection in black train window glass directly behind her. Pale sickly mint fluorescent overhead lighting, rows of faded blue seats and stainless steel poles, underexposure, dark foreground, 35mm pushed film grain, an uncanny quiet moment, observational and asymmetric. No lettering, no text or advertising signs, no borders or graphics.

</details>
