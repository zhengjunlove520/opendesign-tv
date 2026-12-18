# Last Ferry · 末班渡轮

[Download project / 下载项目包](last-ferry.opentv.zip?raw=1) · [OpenTV setup](../../README.md#quick-start) · [中文安装指南](../../README.zh-CN.md#quick-start)

A woman is alone on the deck. A cassette slides up to her boot. Who pressed play?

甲板上只有她一个人。一盘磁带滑到脚边。是谁按下了播放键？

[![Three pencil storyboard panels / 三格铅笔分镜](../../docs/assets/readme/stills/ferry-boards.webp)](../../docs/assets/readme/stills/ferry-boards.webp)

In **Projects → Import archive**, select the ZIP as downloaded. Open **01 · Last Ferry** to inspect the three keyframes in Storyboard. Open **02 · Cassette** to try the two cameras on the prop. The clip nodes have motion cues but no video yet. Running them may incur provider charges.

在**项目 → 导入项目包**中选择未解压的 ZIP。打开 **01 · Last Ferry**，切到分镜视图查看三张关键帧。打开 **02 · Cassette** 可以切换两个机位。视频节点已填好运镜提示，尚未生成视频。运行时可能产生模型费用。

<p><a href="canvas.webp"><img src="canvas.webp" width="49%" alt="Shot branches / 镜头分支"></a> <a href="storyboard.webp"><img src="storyboard.webp" width="49%" alt="Storyboard timing / 分镜时间线"></a></p>

## A 15-second cut · 15 秒剪辑练习

| Shot / 镜头 | Direction / 调度 | Sound cue / 声音设计 |
| --- | --- | --- |
| [00–05 · Crossing](crossing.webp) | Hold the headland steady as the wake widens.<br>固定岬角的位置，让尾浪慢慢展开。 | Engine hum and a single horn.<br>压低引擎声，汽笛只响一次。 |
| [05–10 · Tape](tape.webp) | Stay close. A boot stops short of the tape.<br>贴近甲板，鞋尖停在磁带前。 | A plastic clack. Cut the wind.<br>塑料壳轻轻一磕，风声突然断掉。 |
| [10–15 · Turn](turn.webp) | Eyes first, then the head. Hold the look.<br>视线先动，慢半拍再回头，停住。 | Click. Let the wind rush back in.<br>播放键咔哒一响，风声重新涌进来。 |

The timings and sound cues are a plan. The archive contains neither a rendered movie nor audio tracks. Try a second cut where the click comes just before the close-up ends.

时长和声音都是剪辑建议。项目包内没有成片和音轨。再剪一版，把播放键的声音提前到特写结束之前，听听悬念有什么变化。

## From prop to insert · 从道具到特写

<p><a href="cassette.glb"><img src="cassette.png" alt="Sculta cassette render / 磁带模型渲染图" width="35%"></a> <a href="tape.webp"><img src="tape.webp" alt="Generated cassette insert / 磁带特写概念帧" width="62%"></a></p>

The left view comes directly from [the Sculta source](cassette.sculta). The right frame uses that view and the storyboard as image references. Compare the stripe, the label corners and the position of the reels. The image model interprets those details freely.

左图由 [Sculta 源码](cassette.sculta)直接渲染。右图将左图与分镜一起作为生图参考。对比标签上的红条、纸角和两个卷轴的位置，可以看出生图时哪些细节发生了变化。

[GLB](cassette.glb?raw=1) · [Render / 渲染图](cassette.png) · [Image prompts / 生图提示词](../../docs/assets/readme/stills/) · [More sets / 更多布景](../sets/)

![Select Insert or Overhead on the Cassette canvas / 在磁带画布切换斜视或俯视机位](stage.webp)

Select **01 · Insert** or **02 · Overhead** under the preview. The preset menu selects what **Build 3D** will generate next. Leave that button alone to keep the cassette in the shot.

在预览下方点击 **01 · Insert** 或 **02 · Overhead** 切换机位。上方的预设菜单用于选择下一次要生成的模型。查看磁带时无需点击“生成白模”。

Run this from the repository root to rebuild the 100 × 64 mm prop. The command writes two files to the current directory.

在仓库根目录运行以下命令，重新构建 100 × 64 毫米的道具。模型和预览图会写入当前目录。

```sh
npx -y -p sculta-3d@0.4.7 sculta eval \
  --scene --unit mm --strict \
  --out cassette.glb --render cassette.png \
  --view iso --size 768 \
  examples/last-ferry/cassette.sculta
```

For another view, ask your [connected agent](../../README.md#technical-guide) to call `opentv_render_3d_views` with the imported project ID, `glbRelativePath` set to `assets/3d/cassette.glb` and `views` set to `top`. This adds a PNG to the imported project.

想多试一个角度，可以让[已接入的助手](../../README.zh-CN.md#technical-guide)调用 `opentv_render_3d_views`，传入导入后的项目 ID，将 `glbRelativePath` 设为 `assets/3d/cassette.glb`，`views` 设为 `top`。项目中会新增一张俯视图。
