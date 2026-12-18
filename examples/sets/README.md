# On set · 布景与声音练习

These five models are built from [OpenTV’s Sculta presets](../../server/media/sculta.ts). The previews come from Sculta 0.4.7 with an isometric camera. Click an image to open the GLB, or use its preset ID to rebuild the scene.

下面五个模型均来自 [OpenTV 的 Sculta 预设](../../server/media/sculta.ts)，预览图由 Sculta 0.4.7 等距机位渲染。点击图片可下载 GLB，也可以按预设 ID 在项目里重新生成。

| GLB | Preset | Camera exercise / 机位练习 |
| --- | --- | --- |
| [![Room](interior-stage-room.png)](interior-stage-room.glb?raw=1) | `interior-stage-room` | Place two actors on opposite sides of the room. Cut to a reverse angle without swapping their screen positions.<br>两名演员分站房间两侧。切到反打机位，保持人物在画面中的左右关系。 |
| [![Lamp](cyber-street-lamp.png)](cyber-street-lamp.glb?raw=1) | `cyber-street-lamp` | Start on a pool of light. Tilt up until the sign enters the frame.<br>先拍地上的光斑，向上摇到招牌刚好入画。 |
| [![Pavilion](tang-pavilion-base.png)](tang-pavilion-base.glb?raw=1) | `tang-pavilion-base` | Put a column in the foreground. Move sideways until a figure appears.<br>让立柱挡住前景，横移机位，露出柱后的人。 |
| [![Airlock](scifi-airlock-door.png)](scifi-airlock-door.glb?raw=1) | `scifi-airlock-door` | Try a symmetrical front view. Then lower the camera until the frame towers over the actor.<br>先拍正面对称构图，再压低机位，比较门框和人物的比例。 |
| [![Pedestal](hero-prop-pedestal.png)](hero-prop-pedestal.glb?raw=1) | `hero-prop-pedestal` | Frame the top surface. Match its edge to the label in [Last Ferry](../last-ferry/tape.webp) for a graphic match cut.<br>给台面一个特写，让轮廓与[磁带标签](../last-ferry/tape.webp)的斜边对齐，再切镜头。 |

### Try a setup · 试摆机位

Use a fresh canvas and a [connected agent](../../README.md#technical-guide). Sculta runs as an external program. Its first run may fetch the package. The workflow writes local assets.

新建一张画布并[接入助手](../../README.zh-CN.md#technical-guide)。Sculta 是独立的建模工具，首次运行时可能需要下载安装包。下面的练习会把模型和预览保存到当前项目。

> Build the interior-stage-room preset with opentv_build_3d_sculta. Use the returned GLB path in opentv_stage_update on this canvas. Call opentv_render_3d_views twice, once for top and once for front. Stop after the local previews.

> 用 opentv_build_3d_sculta 生成 interior-stage-room 预设。把返回的 GLB 路径交给 opentv_stage_update，放到当前画布上。调用两次 opentv_render_3d_views，分别渲染 top 和 front。看到两张本地预览后就停下。

[Sculta guide / 建模指南](../../skills/opentv-3d-sculta/SKILL.md) · [Original cassette prop / 原创磁带道具](../last-ferry/cassette.sculta)

<a id="sound"></a>

## Night Shift · 夜班

![Steam rising over the counter / 夜班厨房的蒸汽](../../docs/assets/readme/stills/night-shift.webp)

Record three sounds separately with your phone. Capture ten seconds of room tone, a rolling boil and one tap of the strainer. Carry the boil over the cut to the cook’s hands, then stop it on the tap. Play the sequence with the picture hidden. Can you still tell when the action changes?

用手机分开录三段声音。先录十秒厨房底噪，再录沸水声，最后录一下漏勺碰锅沿。切到手部特写时保留沸水声，等漏勺落下才收掉。闭眼听一遍，能不能听出动作发生变化的时刻？

Try the same edit with the ferry. [Oceanwavescrushing.ogg by Luftrum](https://commons.wikimedia.org/wiki/File:Oceanwavescrushing.ogg) is a two-minute coastal recording. If you use it, credit Luftrum, link the source and [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/), and describe your edits.

换到渡轮场景也可以练同样的剪法。[Luftrum 录制的两分钟海浪声](https://commons.wikimedia.org/wiki/File:Oceanwavescrushing.ogg)可用于练习。使用时标注作者 Luftrum，附上原始链接与 [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)，并说明做了哪些剪辑。

<a id="trailer"></a>

## Signal · 信号

![A truck approaches a remote radio dish / 货车驶近山顶天线](../../docs/assets/readme/stills/signal.webp)

1. **Draw the reveal.** Follow [Blender Studio’s storyboard guide](https://studio.blender.org/tools/artist-guide/pre-production/storyboard). Sketch a wheel, a bend in the road and a wide shot of the dish. Hide the destination until the last panel.
2. **Build the road.** Use [Kenney’s Racing Kit](https://kenney.nl/assets/racing-kit) for a vehicle and track. Frame the scene in Blender and export a GLB or render a still for OpenTV. Study [Charge](https://studio.blender.org/projects/charge/) for the change of scale between a character and a large set.
3. **Check the light.** Try the [Ouchy Pier](https://polyhaven.com/a/ouchy_pier) and [Small Harbor 01](https://polyhaven.com/a/small_harbor_01) environments in Blender. Keep the lens fixed. Compare the highlight on the vehicle. Try [Rusty Metal 02](https://polyhaven.com/a/rusty_metal_02) on the antenna base.

1. **画出悬念。** 参考 [Blender Studio 分镜指南](https://studio.blender.org/tools/artist-guide/pre-production/storyboard)，依次画出轮胎、弯道和天线远景。只在最后一格揭开目的地。
2. **搭出道路。** 用 [Kenney 赛车套件](https://kenney.nl/assets/racing-kit)布置车辆和赛道。在 Blender 里取景，导出 GLB 或静帧供 OpenTV 使用。看一遍短片 [Charge](https://studio.blender.org/projects/charge/)，留意人物与大型场景之间的景别变化。
3. **对照光线。** 在 Blender 里固定镜头，切换 [Ouchy Pier](https://polyhaven.com/a/ouchy_pier) 和 [Small Harbor 01](https://polyhaven.com/a/small_harbor_01) 两种环境光，对比车身高光。天线基座可以试用 [Rusty Metal 02](https://polyhaven.com/a/rusty_metal_02) 材质。

The two concept images are [generated studies](../../docs/assets/readme/stills/). External assets are linked separately. Kenney marks the Racing Kit as CC0, and [Poly Haven’s asset license](https://polyhaven.com/license) covers its downloadable assets. Check the source pages for terms before redistributing other material.

两张概念图都是[生图练习](../../docs/assets/readme/stills/)，外部素材请从原页面获取。Kenney 赛车套件标注为 CC0，Poly Haven 下载素材适用[其素材许可](https://polyhaven.com/license)。转发其他内容前，请查看各自来源页的条款。
