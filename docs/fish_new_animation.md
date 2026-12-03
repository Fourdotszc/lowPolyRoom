# 给新角色加一段动画：完整流程

写给要做新动作的会话。按顺序做完每一步，新动画才会在房间里出现：有法线光照、轮廓光、逐帧裁切、GPU 压缩、正确的影子。

先读一遍 [fish_state_machine.md](fish_state_machine.md)：状态图、姿势、地点、交互都在里面。本文只讲**怎么做出一段新动画并接进去**。

## 0. 先想清楚这段动画是什么

每段动画都是状态图上的一条边或一个循环，决定了首尾帧和接入方式：

| 类型 | 首帧 → 尾帧 | 例子 | 接进 `machine.js` 的哪里 |
|---|---|---|---|
| 待机循环 | 某姿势 → 同一姿势 | `sit_idle` | `POSES[姿势].idle` |
| 过渡 | 姿势 A → 姿势 B | `stand_up` | `EDGES` |
| 站立单次表演 | 站 → 站 | `hop`、`eat` | `ONE_SHOTS`（以及点击 / `BEHAVIOUR`） |
| 新姿势 | 姿势 A → （生成时产生新姿势） | `fall_asleep` 产生 `sleep` | `POSES` + `ALLOWED` + `EDGES` |

- **新姿势**：先做一段"没有尾帧"的过渡（`fish_batch.py` 里 `makes` 填新姿势名）。它通过 QC 后，最后几帧里最稳定的一帧会存成这个姿势的 PNG，之后以它为首帧或尾帧的段才能开始生成。
- **左右**：同一个视角只生成一个方向，另一个方向由房间程序镜像。约定是尾巴拖在身后：正面走朝左（`faces: left`）。
- **视角**：背面的动作在 `fish_h3.py` 的 `VIEW` 里写明（例如 `"seen from behind"`）。

## 1. 写提示词：`scripts/fish_h3.py`

三张表，键都是任务 id（不带 `new_` 前缀）：
- `MINIMAL[id]`：动作本身。写清楚节奏、幅度、四肢怎么动、表情。H3 实际做出来普遍比提示词慢，大约慢 2 倍，所以"约 1 秒"要按更快去写，或者后面用播放速度补（第 6 步的 `play`）。
- `STAY[id]`：保持在原地、大小不变。新动作默认会自动加上一句"她留在原地"，跳上跳下这类另有专门写法。
- `END[id]`：结尾怎么收。
  - 有尾帧的过渡：用 `_TO_LAST` 或 `_hold(...)`，先做完动作再定住。
  - 循环：默认"结束在第一帧"。

参考已有的 `hop`、`eat`、`phone_out_sit` 怎么写。另外，提示词里只要求她在原地动，在房间里的移动由程序来做。

## 2. 登记任务并生成：`scripts/fish_batch.py`

在 `JOBS` 里加一行：

```python
"新id": (秒数, "首帧姿势", "尾帧姿势" 或 None, "产生的新姿势" 或 None),
```

姿势 PNG 都在 `POSES`（`renders/fish_h3/` 下 1344×768 的绿幕图）。

```powershell
python scripts/fish_batch.py status
python scripts/fish_batch.py run --only 新id
```

注意：
- **API key**：存在 `~/.minimax_api_key`，只由 `fish_h3.minimax_key()` 读取，只发给 MiniMax 的接口。**不要**让用户把 key 贴进对话，**不要**打印它，也不要去翻用户电脑上的其他凭据文件。
- **花钱**：生成是付费的（国内站，约 ¥2–4 一段）。`BUDGET`（¥200）按 `renders/fish_h3/batch_state.json` 里累计的 `spent` 计算，之前已经用掉约 ¥100，超了会拒绝提交。开跑前告诉用户大概要花多少。
- **QC**：每段生成后自动用 `fish_qc.py` 检查绿幕。失败会自动重生成一次，再失败就标记为失败；看 `<clip>_qc.png`，红框是不合格的帧。
- **验收**：先看内容对不对，不对就改提示词，`python scripts/fish_batch.py redo 新id` 后重跑。

```powershell
python scripts/fish_review.py renders/fish_h3/review_新id.png 新id
```

输出在 `renders/fish_h3/new_<id>_mm_MiniMax-H3_768P_<秒>s/`（帧目录）和同名 `.mp4`。

## 3. AI 超分（给高清图集用）

把新段的帧目录加进 `renders/fish_h3/upscale_list.txt`，一行一个，然后用 ComfyUI 的 Python 跑。已经做过的会跳过：

```powershell
D:/ComfyUI/ComfyUI_windows_portable/python_embeded/python.exe scripts/fish_upscale.py --list renders/fish_h3/upscale_list.txt
```

输出 `<帧目录>_x2/`。超分要在抠像**之前**做：模型面对的是绿幕边缘，效果更好。

## 4. 抠像

```powershell
python scripts/fish_key_batch.py 新id
python scripts/fish_key_batch.py --hi 新id
```

- 第一行抠普通版，输出 `renders/fish_h3/keyed/new_<id>_mm.webm`。
- 第二行抠超分后的高清版，输出 `new_<id>_mm_hi.webm`。

两者都以站立正面锚点来定大小和脚线，所以每个姿势在房间里的个头一致。

## 5. 做 sprite 图集：`scripts/build_sprites.py`

先登记：
- 循环加进 `_NEW_LOOPS`，例如 `"新id": {"search": (0.0, 5.2), "min": 4.5, "max": 5.2}`：在这个时间范围里找首尾最接近的一段作循环。
- 单次加进 `_NEW_ONCE`，自动加 `trim`，把结尾长时间的定格剪掉。

可选参数：
- `"play": N`：播放帧率。H3 慢的话调快，见 `_FAST`：转身 24，起身、躺下这类 18。
- `"faces": "left"`：这段的朝向（镜像用）。
- `"air": "up"/"down"`：跳上、跳下家具，自动测出离地的帧。

```powershell
python scripts/build_sprites.py --only new_新id
```

输出 `web/public/fish/new_<id>.webp`（普通，格子图集）和 `new_<id>_hi.webp`（高清），并写进 `sprites.json`。sprite 里还会自动记下：
- `box`：这段的画布范围；
- `ground`：躺、坐时最低点低于脚线多少，房间里会把她抬起来，免得陷进地板。

**重要**：`build_sprites.py` 会重写这段在 `sprites.json` 里的整条记录，`normal`、`ktx2`、`pack` 都会被清掉。所以下面第 6、7 步每次重建后都要重跑。

## 6. 法线和轮廓距离：`scripts/fish_normals.py`

法线图同时包含两样东西，**一条命令一起生成**：
- **RGB = 法线**：让她按每个像素的朝向受光。用 NormalCrafter（AI 视频法线模型）生成。
- **Alpha = 离轮廓多远**：一张距离场，给轮廓光（rim light）用，决定轮廓那一圈有多宽、往哪个方向。`--ai`、`--none`、`--keep` 都会写这一项。

```powershell
# 正常做法：AI 法线 + 轮廓距离，约 1 分钟 / 60 帧，显存峰值约 4.4 GB
D:/ComfyUI/ComfyUI_windows_portable/python_embeded/python.exe scripts/fish_normals.py new_新id --ai
```

输出 `web/public/fish/new_<id>_n_ai.webp`（和普通图集同样的格子排布），并在 `sprites.json` 里记上 `normal`。

其他用法：
- `--keep`：保留现有法线，只重写轮廓距离（比如重建 sprite 后，法线不想重算时）。
- `--none`：平的法线，只要轮廓距离（没有合适法线时，至少有轮廓光）。
- 不加参数：不用 AI，按轮廓"吹气球"算法线，效果差一些，只作备用。

做完在房间里看看。如果某个部位（比如下巴）显得太凸，目前没有逐部位控制，只能整体调强度：`fish.js` 的 `NORMAL_STRENGTH`。

## 7. 逐帧裁切 + GPU 压缩：`scripts/fish_ktx2.py`

```powershell
python scripts/fish_ktx2.py new_新id
```

这一步把格子图集里的每一帧裁到她自己的范围（四周留 2 px 空白），紧密排进一张图，再压成 KTX2（Basis ETC1S）。普通、高清、法线**三张图用同一套裁切**。

输出：
- `new_<id>.ktx2`、`new_<id>_hi.ktx2`；
- `new_<id>_n_pack.webp`：裁切后的法线图。法线需要精度，所以不压缩。

`sprites.json` 里写上 `ktx2`、`hi.ktx2`、`pack`（每帧在图集和格子里的位置）。

这一步需要 Node 和 basisu，位置见 `scripts/basisu_wasi.mjs`，默认 `D:/tools/basisu/basisu_st.wasm`。

检查裁切对不对（逐帧抽样，三张图都核对，并确认没有一帧被裁掉身体）：

```powershell
python scripts/fish_pack_check.py new_新id
```

应输出 `OK`。

**顺序永远是：`build_sprites.py` → `fish_normals.py` → `fish_ktx2.py`。**

**重做了吃饭团（`new_eat`）的话**，还要跑 `python scripts/fish_onigiri.py`。丢进房间的饭团是从这段第 0 帧里抠出来的（`onigiri.png` / `onigiri.json`）；她走去吃时会站到这一帧的饭团正好盖住地上那个的位置，换了动画就得重新抠、重新量。 只改了法线，也要再跑 `fish_ktx2.py`，因为裁切后的法线图是它生成的。

## 8. 接进状态机：`web/src/fish/machine.js`

按第 0 步的类型：
- **待机循环**：`POSES.<姿势>.idle = 'new_<id>'`。
- **过渡**：`EDGES` 里加 `['姿势A', '姿势B', 'new_<id>']`。规划器按广度优先自动找路径，不用写别的。
- **新姿势**：
  - `POSES` 里加 `{ idle: ... }`；
  - `ALLOWED` 里写在哪些地点允许（地板、床、沙发、椅子）；
  - 进出这个姿势的 `EDGES`。
- **站立单次表演**：`ONE_SHOTS` 里加 `名字: 'new_<id>'`。然后可以：
  - 在 `BEHAVIOUR` 里给某个状态加权重，让她自己偶尔做；
  - 或在点击处理里接上（在 `machine.js` 的点击函数里：点头是 `petted`，点脸是 `pinched`，点身体是 `hop`）。
- **说话气泡**：`say(...)`。

还要在 `web/public/fish/review.html` 里加一个 `<figure>`，所有动画的预览页是手写的列表，不会自动出现。在 [fish_state_machine.md](fish_state_machine.md) 的状态图、表格里也补上。

## 9. 在房间里验证

打开 `http://localhost:5173/?fish=new`，在控制台：

```js
__fish.do('姿势名')       // 进入某姿势，或 __fish.do('新单次表演名')
__fish.play('名字')       // 播一个 ONE_SHOTS 里的表演
__fish.freeze(true, 帧号) // 停在某帧仔细看；freeze(false) 恢复
__fish.hi()               // 高清图集是否都载入了
__fish.state              // 当前姿势、地点、队列
```

逐项看：
- 首尾帧和相邻动画接得上，没有跳变、闪一帧。
- 播放速度合适，不合适就调第 5 步的 `play`。
- 坐、躺的姿势落在地板上，没有陷下去或浮起来（`ground`）。
- 法线光照和轮廓光正常；卡通模式下也看一遍。
- 影子：她的投影和身体接得上，脚下的圆形接触阴影在。这两样都是程序按每一帧自动算的，不需要对新动画做任何事。如果某个姿势看起来不对，相关的数值在 `fish.js` 的 `GROUND` 和 `BLOB`。
- 控制台没有报错。

如果页面在后台，浏览器会暂停刷新。可以用 `__fish.tick(1/60)` 一帧一帧手动推进，再用 `__room.composer.render()` 渲染。

## 10. 提交

- 要提交：
  - 脚本和代码的改动；
  - `web/public/fish/` 下这段的 `new_<id>.webp`、`new_<id>_hi.webp`（源图集）、`new_<id>_n_ai.webp`（源法线）、`new_<id>.ktx2`、`new_<id>_hi.ktx2`、`new_<id>_n_pack.webp`；
  - `sprites.json`、`review.html`、文档。
- **不提交** `renders/` 下的生成中间产物（帧目录、mp4、webm、测试截图）。它们很大，`renders/fish_h3/` 已经在 `.gitignore` 里。
- 只在用户要求时提交；在 `main` 上的话先开分支。

## 文件一览

| 步骤 | 脚本 | 产出 |
|---|---|---|
| 提示词 | `scripts/fish_h3.py`（`MINIMAL` / `STAY` / `END` / `VIEW`） | — |
| 生成 | `scripts/fish_batch.py`（`JOBS`）+ `fish_qc.py` | `renders/fish_h3/new_<id>_mm_*` |
| 预览帧 | `scripts/fish_review.py` | 对比图 |
| 超分 | `scripts/fish_upscale.py`（ComfyUI Python） | `<帧目录>_x2/` |
| 抠像 | `scripts/fish_key_batch.py`（`--hi`） | `renders/fish_h3/keyed/new_<id>_mm(_hi).webm` |
| 图集 | `scripts/build_sprites.py`（`_NEW_LOOPS` / `_NEW_ONCE` / `_FAST`） | `new_<id>.webp`、`new_<id>_hi.webp` |
| 法线 + 轮廓距离 | `scripts/fish_normals.py --ai`（ComfyUI Python） | `new_<id>_n_ai.webp` |
| 裁切 + 压缩 | `scripts/fish_ktx2.py` | `new_<id>.ktx2`、`new_<id>_hi.ktx2`、`new_<id>_n_pack.webp` |
| 检查裁切 | `scripts/fish_pack_check.py` | OK / MISMATCH |
| 接入 | `web/src/fish/machine.js`、`web/public/fish/review.html` | — |
