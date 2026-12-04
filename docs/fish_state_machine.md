# 新人设（NewSetting.png）动画状态机

在房间里查看：`http://localhost:5173/`（新角色是默认的；老的女仆角色用 `?fish=old`）
所有动画并排预览：`http://localhost:5173/fish/review.html`
加一段新动画的完整步骤（生成 → 超分 → 抠像 → 图集 → 法线和轮廓距离 → 裁切压缩 → 接入）：[fish_new_animation.md](fish_new_animation.md)

## 状态图

每个方框是一个**姿势状态**（带待机循环，或者只是路过）；每条箭头是一段**过渡动画**。
每段过渡都用 MiniMax H3 的首尾帧生成：首帧就是上一段的最后一帧，所以接缝处没有跳变。

```mermaid
stateDiagram-v2
    direction LR
    state "站（正面）\nidle" as stand
    state "站（背面）\n只在走路/转身时出现" as back
    state "站（斜后方，朝左后）\n只在斜着往里走时出现" as back_diag
    state "坐\nsit_idle" as sit
    state "侧躺\nlie_idle" as lie
    state "趴\n只为玩手机" as prone
    state "睡\nsleep" as sleep
    state "站着拿手机\nphone_stand" as hold_stand
    state "坐着拿手机\nphone_sit" as hold_sit
    state "趴着拿手机\nphone_prone" as hold_prone

    stand --> back: turn_to_back
    back --> stand: turn_to_front
    back --> back_diag: turn_back_to_diag
    back_diag --> back: turn_diag_to_back
    stand --> back_diag: turn_to_diag
    back_diag --> stand: turn_diag_to_front
    back_diag --> back_diag: turn_diag_lr（镜像=反方向）
    stand --> stand: turn_lr（镜像=反方向）· hop · petted · pinched · eat · pet_cat
    back --> back: turn_back_lr（镜像=反方向）
    sit --> sit: sit_petted · sit_pinched
    stand --> sit: sit_down
    sit --> stand: stand_up
    stand --> lie: lie_down_stand
    lie --> stand: get_up
    sit --> lie: lie_down
    lie --> sit: sit_up
    lie --> sleep: fall_asleep
    sleep --> lie: wake_up
    lie --> prone: roll_prone
    prone --> lie: roll_side
    stand --> hold_stand: phone_out_stand
    hold_stand --> stand: phone_in_stand
    sit --> hold_sit: phone_out_sit
    hold_sit --> sit: phone_in_sit
    prone --> hold_prone: phone_out_prone
    hold_prone --> prone: phone_in_prone
    back --> sit: jump_up_sit（跳上床/沙发/椅子）
    sit --> stand: jump_down（从家具上跳下）
```

**地点**也是状态的一部分：地板、床、沙发、椅子。

| 地点 | 允许的姿势 |
|---|---|
| 床 | 坐、躺、睡、趴、坐/趴着玩手机 |
| 沙发、椅子 | 坐、坐着玩手机 |
| 地板 | 全部 |

站立只允许在地板上，所以在床上想站起来，只能先坐起、再跳下。

## 怎么运转

- 任何请求（点地板、扔饭团、她自己想做的事）都先变成"目标姿势 + 地点"，再由广度优先搜索规划出最短的过渡链，依次播放。例如她在床上睡着时你点地板：醒来 → 坐起 → 跳下床 → 走过去。
- **正在播放的过渡一定会播完**，规划从它播完后的姿势开始算，所以不会出现"手里的手机突然消失"这种跳变。循环动画（待机、走路）可以随时打断。
- **走路**：按这一步在画面上的方向选走路动画。"朝向"用镜像表示，规则是尾巴总拖在身后。需要换方向时，她会停下来播转身动画，而不是瞬间翻转（按你表里的备注）。
  - 几乎正对画面上方（约 ±25° 以内）：背面走 `walk_back`。
  - 斜着往画面上方：斜后方走 `walk_back_diag`（朝左后；往右上走时镜像）。
  - 其他方向：正面走 `walk`。
  - 三者之间的阈值有重叠（`machine.js` 的 `facingFor`），路线稍微抖一下不会让她来回转身。
  - **转身怎么接**：朝向一共 6 种（正面 / 背面 / 斜后方，各自左右镜像）。每段转身动画是其中两种之间的一条边，见 `machine.js` 的 `FACING_TURNS`。换朝向时按广度优先找最短的转身链，比如从正面转到斜后方是 `turn_to_back` → `turn_back_to_diag`。
  - 直接的转身：正面 ↔ 斜后方（`turn_to_diag` / `turn_diag_to_front`）、斜后方左 → 右（`turn_diag_lr`，镜像就是右 → 左），所以去斜后方或从斜后方回来都只要一段转身。缺了哪段，规划会自动绕道背面。
  - `turn_to_diag` 是 `turn_diag_to_front` 倒着播的（`build_sprites.py` 的 `reverse`）：H3 直接生成的那段是往右绕了一大圈（经过右侧和背面，转了 225°），而倒放的这段走的是近路，经过左侧脸。
  - 斜后方走路第一版是同手同脚（靠镜头那只手和同侧的脚一起往前）。第二版提示词让手臂垂着不摆，实际还是有一点摆动，但方向对了：手和同侧脚反向。
- **跳上家具**：视频里只拍原地跳；从起跳到落地的那几帧（脚本自动测出来的 `air` 帧），房间程序让她沿抛物线从地面跳到坐面上（跳下同理）。坐面高度是在载入时用射线测的，所以床、沙发、椅子共用同一段动画。
  - 水平方向匀速，竖直方向是抛物线：起跳最快，最高点比高的一端（坐面或地面）再高 `JUMP_APEX`（0.1 米），然后落下。见 `machine.js` 的 `liftAt`。
  - 视频里她原地跳得慢，还会在最高处停一会儿。这段自身的升降在 `air` 帧里被扣掉（`fish.js`），所以看到的高度完全由抛物线决定，只保留视频里蹲下、收腿、落座这些身体动作。
  - 两段跳跃都以 30 fps 播放（`build_sprites.py` 的 `_FAST`），在空中约 0.4～0.6 秒。
- **在家具上不穿模**：她是一张平面贴图，站在坐垫正中时，坐垫前沿和扶手会切过她的身体。只要她离开地面，就做两件事：
  - 画面里坐姿的最下沿是腿，屁股在腿后面。所以最下沿往镜头方向前移 `SEAT_FRONT`（0.18 米），看起来屁股才落在坐垫中间。
  - 然后把贴图沿视线拉近、同时按比例缩小：屏幕上不变，深度上刚好排到**坐垫**前面（多 4 厘米）。扶手、椅子框架、搭在扶手上的毯子保持真实深度，离镜头更近的那侧扶手照样挡住她，就像真人坐在椅子里。哪些部件算坐垫见 `SEATS` 的 `cushion`；拉多远按坐垫的实际顶点每帧计算。
  - 椅子的两个扶手在 `build_room.py` 里拆成了单独的物体（`Desk_Chair_Arm_L` / `_R`）。她坐在椅子上时，靠镜头那一侧的扶手**整个**画在她前面：扶手的材质多了一行顶点着色器，只把它在深度上往镜头拉近（屏幕上的像素不变），拉近多少每帧按她的平面算。她一离开椅子就恢复原样。见 `SEATS.chair.arms`。

## 交互

| 操作 | 反应 |
|---|---|
| 点她头顶 | 被摸头（站着 `petted`，坐着 `sit_petted`） |
| 点她的脸 | 被捏脸（站着 `pinched`，坐着 `sit_pinched`） |
| 点她身体 | 开心小跳（`hop`） |
| 她睡着时点她 | 醒来 |
| 她在玩手机时点她 | 收起手机 |
| 点地板 | 从当前姿势起身（必要时先下家具），走过去 |
| 点床 / 沙发 / 椅子 | 走过去、转身背对、跳上去坐好（在别的家具上会先跳下来）。哪些物体算哪个座位：`fish.js` 里 `SEATS` 的 `parts` |
| 扔饭团 | 不管在哪、在做什么，都会过去吃（`eat`） |

## 她自己会做的事（`machine.js` 里的 `BEHAVIOUR`）

在一个姿势里待一会儿（随机 6～14 秒）后，她会按权重随机挑一件事：

| 当前状态 | 可能做的事 |
|---|---|
| 站在地上 | 闲逛、就地坐下、就地躺下、玩手机、小跳、去床/沙发/椅子上坐 |
| 坐在地上 | 站起来、玩手机、躺下、继续坐 |
| 坐在床上 | 玩手机、躺下、跳下来 |
| 坐在沙发/椅子上 | 玩手机、跳下来 |
| 躺着 | 睡觉、趴着玩手机、坐起、起身 |
| 睡觉 | 25～45 秒后醒来 |
| 玩手机 | 8～18 秒后收起 |

## 对照你的表格

| 表格里的动画 | 实现 |
|---|---|
| 向后走 | `walk_back`，和正面走一样带朝向（镜像） |
| 转向（正向） | `turn_lr`，反方向用镜像 |
| 转向（向后转） | `turn_to_back`，以及我补的 `turn_to_front` |
| 转向（背对镜头从左向右） | `turn_back_lr` |
| 开心跳跃 | `hop`：腿不弯、上上下下快速连跳 |
| 站着时坐下 / 坐着站起来 | `sit_down` / `stand_up` |
| 站着时躺下 / 躺着站起来 | `lie_down_stand` / `get_up` |
| 坐着的待机 | `sit_idle` |
| 睡觉 | `fall_asleep` → `sleep`（循环）→ `wake_up` |
| 躺在床上玩手机 | 趴着玩：`roll_prone` → `phone_out_prone` → `phone_prone` → `phone_in_prone` → `roll_side` |
| 站着玩手机 / 坐着玩手机 | 各三段：拿出、玩（循环）、收起 |
| 背身跳上某个地方并坐着 | `jump_up_sit`（床、沙发、椅子共用） |
| 从某个地方跳下 | `jump_down` |
| 躺下（坐→躺） / 坐起 | `lie_down` / `sit_up` |
| 俯身摸小猫 | `pet_cat`（见下方"待你决定"） |
| 被抚摸 / 被捏脸 | 站着 `petted` / `pinched`；坐着（地上或床、沙发、椅子上）`sit_petted` / `sit_pinched` |

**我补上的（为了让状态机闭合）**
- 背面站姿：走路和转身需要。
- `turn_to_front`：表里只有"向后转"。
- `lie_idle`：躺着时的待机，否则只能定格。
- 睡觉拆成入睡 / 睡 / 醒三段。
- 趴下和翻回侧躺。
- 吃饭团 `eat`：房间里扔饭团的功能原本会让新角色换回女仆装吃饭。

## 待你决定 / 已知限制

- **小猫**：她的猫是一只像素小猫（`web/src/fish/cat.js`，图集由 `python scripts/fish_cat.py 猫.gif` 生成为 `public/fish/cat.png` / `cat.json`），坐在 `fish.js` 的 `CAT` 位置。
  - 她站着时会时不时走过去摸它，点猫也会让她过去摸。
  - 她站在猫身后，位置按 `petSpot` 算，让 `pet_cat` 里她蹲下时的手（`PET_HAND`）在画面上正好落在猫头上。
  - 摸的时候只有她的手臂画在猫前面，铺在地上的头发和脚都在猫后面；其余时候猫在她前面；被摸时猫闭着眼。
  - 手臂的范围是每帧一个凸多边形，存放在 `public/fish/new_pet_cat_arm.json`，由 `python scripts/fish_arm.py` 按颜色找出袖子和手生成。重新生成 `pet_cat` 动画后要重跑这一步。
  - `__fish.petCat()` 可以直接让她去摸。
- **"躺下/坐起只在床上"**：表里写的是只在床上，但"站着时躺下""躺着站起来"又是在地板上的。我让躺这类姿势在地板和床上都能用。如果只想在床上躺，把 `machine.js` 里 `ALLOWED` 的 `LYING` 改成 `['bed']` 即可。
- **速度**：H3 生成的大部分过渡都比提示词要求的慢（"约 1 秒的转身"实际约 2.5 秒）。所以我按类型加速播放：转身 2 倍速，起身、躺下、跳上跳下、拿出收起手机 1.5 倍速；小跳、被摸、被捏、吃饭团这类表演动作保持原速。觉得哪段太快或太慢，改 `build_sprites.py` 里的 `_FAST`。
- **颜色**：串联生成时，每一代都比上一代略暗一点，链条最末端（趴着玩手机）比站姿暗约 5%。相邻两段接缝处只差约 2%，看不出来，所以没有做校正。
- **个头**：`fish.js` 顶部的 `SCALE`（1 = 0.8 米高，现在是 1.2）。走路速度和脚下的影子会跟着一起缩放，所以改大小时脚步不会打滑。
- **显存**：新角色的图集是 GPU 压缩纹理（见下方"高清"），每帧只留她自己的范围，普通 + 高清全部常驻约 0.9 GB；法线图（未压缩，全部约 300 MB）只有 20 秒内用过的留在显存里（`fish.js` 的 `evict`）。

## 重新生成

```powershell
python scripts/fish_batch.py status            # 每段的状态
python scripts/fish_batch.py redo turn_lr      # 标记重做某一段
python scripts/fish_batch.py run               # 生成所有待做的（按依赖顺序，最多 24 段并行）
python scripts/fish_key_batch.py --all         # 全部重新抠像
python scripts/build_sprites.py --only new_turn_lr   # 重建某段 sprite（new_* 都可以）
```

### 高清（AI 超分）

镜头近时原来的贴图分辨率不够（她站着只有约 213 px），所以每段都先用 AI 超分再抠像：

```powershell
# 1. 超分绿幕原帧：Real-ESRGAN realesr-animevideov3（ComfyUI 的 models/upscale_models 里），x4 后缩到 x2，已做完的跳过
D:/ComfyUI/ComfyUI_windows_portable/python_embeded/python.exe scripts/fish_upscale.py --list renders/fish_h3/upscale_list.txt
# 2. 在 3 倍画布上抠像（4 个并行），输出 keyed/new_*_mm_hi.webm
python scripts/fish_key_batch.py --hi
# 3. 每段出两张图集：new_x.webp（普通，启动时全部加载）和 new_x_hi.webp（高清，约 720 px）
python scripts/build_sprites.py --only new_idle new_walk ...
```

房间里用的是 GPU 压缩纹理（KTX2，Basis ETC1S），由 `scripts/fish_ktx2.py` 从 webp 图集转出：
- 逐帧裁切：webp 图集里每帧都是同样大的格子（能装下这段最大的姿势），转换时每帧裁到她自己的范围（四周留 2 px 空白），再紧密排进一张图，面积是原来的约 80%。普通、高清、法线三张图用同一套裁切；`sprites.json` 里每段的 `pack` 记着每帧在图里的位置和在格子里的位置。`fish.js` 每帧把面片缩成这一帧的框（`setQuad`），画面和不裁切时逐像素一样（`renders/pack_test/check_uv.py` 对 36 段逐帧抽样核对过）。
- 在显卡上一直保持压缩（桌面显卡是 BC7）：36 段高清全部加载约 835 MB 显存（解压的 webp 格子图要约 4.4 GB），普通图集约 74 MB。下载：高清 69 MB，普通 12 MB，裁切后的法线图 `<id>_n_pack.webp` 79 MB（透明部分本来就压得很小，所以下载几乎没变，省的主要是显存）。
- 画质：近看深色头发的大块区域有很淡的斑驳，其他看不出来（对比见 `renders/ktx_test/`）。UASTC 和 webp 一样好但下载约 3 倍，所以没用。
- 普通图集启动时全部加载。高清图集在她出现后在后台全部载入（先载正在播的那段），一直常驻，所以切换动画时不会再出现低清；每段在单独一帧里上传到显卡（压缩数据不用解码，一次 10–30 毫秒，只在启动后几秒内发生），上传后释放内存里的副本。
- 她在屏幕上够大（站高超过约 300 物理像素）时用高清图集，否则用普通的（小的时候普通图集反而不闪）。
- 转码器在 `web/public/basis/`（three.js 自带的 basis_transcoder）。重新生成：`python scripts/fish_ktx2.py`（全部，8 个并行约 7 分钟）或 `python scripts/fish_ktx2.py new_idle`。编码器是 Binomial 官方的 basisu（WASI 版 `D:/tools/basisu/basisu_st.wasm`，用 Node 跑，见 `scripts/basisu_wasi.mjs`）。
- 注意：`build_sprites.py` 重建某段后，要再跑 `fish_normals.py <id> --keep`（或 `--ai`）和 `fish_ktx2.py <id>`，因为重建会覆盖 `sprites.json` 里这段的 `normal`、`ktx2` 和 `pack` 记录；只改了法线也要再跑 `fish_ktx2.py <id>`（裁切后的法线图是它生成的）。
- `__fish.hi()` 可以看当前加载了哪些。

### 法线和轮廓光（36 段都有 AI 法线）

她原来是一张正对镜头的平面，灯只能整体调亮调暗。有法线图的动画按每个像素的朝向受光：
- `python scripts/fish_normals.py new_idle`：不用 AI，把每帧的轮廓"吹成气球"算出法线，写成 `new_idle_n.webp`（和普通图集同样的排布），并在 `sprites.json` 里记上 `normal`。注意：`build_sprites.py` 重建这一段时会丢掉这条记录，要重新跑一次。
- 法线图的透明通道是"离轮廓多远"（给轮廓光用）。`--none`：只写距离、法线是平的；`--keep`：保留现有法线，只重写距离。重建某段 sprite（`build_sprites.py`）后要重新跑一次，`sprites.json` 里的 `normal` 记录会被覆盖。
- 全部 36 段：`D:/ComfyUI/ComfyUI_windows_portable/python_embeded/python.exe scripts/fish_normals.py <所有 new_* id> --ai`，约 35 分钟，结果 `*_n_ai.webp` 共约 85 MB（每段做完就写一次 `sprites.json`，中途停了也保留已做的）。房间里不等它们：角色先出场，法线图之后在后台 3 个一组载入，某段的图到了之前那段用平的光照。
- AI 版：`D:/ComfyUI/ComfyUI_windows_portable/python_embeded/python.exe scripts/fish_normals.py new_idle --ai` 用 NormalCrafter（视频法线模型，帧与帧之间稳定）算出 `new_idle_n_ai.webp`，有脸、头发分缕、衣服、尾巴的起伏。输入是高清图集的帧（灰底，512×512），所以和颜色逐像素对齐。一段 59 帧约 1 分钟，显存峰值约 4.4 GB。安装位置见 `scripts/fish_normals_ai.py` 开头（权重在 ComfyUI 的 `models/diffusers/NormalCrafter`，代码和 diffusers 在 `D:/ComfyUI/NormalCrafter`，都不动 ComfyUI 自己的环境）。
- `lighting.js`：法线只决定每盏灯的光**怎么分布**在她身上，不决定这盏灯**照不照得到**她：每盏灯给她的总光量和平面角色一样（包括包裹光），朝向灯的部分最多亮到 1 + `SHAPE` ×（倾斜量）倍，背向的部分相应变暗。`SHAPE` 2.5（`__fish.light.uFishShape.value` 可实时调），法线强度 `NORMAL_STRENGTH` 1.5（`fish.js`）。直接用法线和光的夹角不行：画出来的角色法线几乎都朝镜头，身后的灯（比如窗外的太阳）就完全照不到她，窗框的影子也就打不到她身上。PBR 和卡通模式都用这种柔和的明暗（卡通模式下环境光和房间一样提亮）。
- 轮廓光（`lighting.js` 的 `RIM`）：完全由房间里的灯决定。她轮廓内的一圈按"朝外、侧向的表面"正常受光（灯的颜色、亮度、距离、阴影遮挡都和别的表面一样），分漫反射（乘她自己的颜色）和掠射反光（灯本身的颜色，只有灯在她侧后方时才反射得到镜头）。每盏灯的带子**宽度由这盏灯的轮廓光相对她身上全部光照有多强决定**（r = 轮廓光亮度 ÷ (她身上的总光量 + `floor`)）：从身后主导的强光是宽带，补光和弱光一条细线，房间整体暗时都变窄；最宽是她屏幕身高的 `width`（3%），r 到 `ref` 时约为最宽的 2/3；带内亮度均匀，内边缘干净。她身上的总光量每帧在 CPU 上算（`keyLight`）。户外灯（照鲸鱼和湖的 `Moon_Outside`，不投影子）对她和对房间一样按场景的 `sunOut.indoors` 透进来（之前她没有这层屏蔽，户外灯穿墙照在她身后，白天黄昏都有一条宽带）。离轮廓多远来自法线图的透明通道（`fish_normals.py` 预先算好的距离场，小的抠像破洞会补上），AI 法线图里就带着这个距离（`--ai` 和 `--keep` 都会写）。实时调：`__fish.light.uFishRimRef.value`（越小越宽）、`uFishRimFloor.value`（越大暗处越窄）、`uFishRimWidth.value`（最宽）、`uFishRim.value.x`（反光强度，1 是物理值）。
- 二分（两色）试过，效果不如柔和的，默认关闭（`FISH_TOON.amount = 0`）；想再试：`__fish.light.uFishCel.value = 1`，开卡通模式。做法：她整体的亮度和颜色还是按平面角色从房间的灯算（所以和房间协调），法线只决定每个像素在亮面还是暗面：
  - 主光（`keyLight`）：每帧把照到她胸口的灯按亮度、距离、聚光范围合成一个方向；灯越集中在一边，暗面越明显（从四面八方来的光不分明暗）。
  - 亮暗按"法线相对平面角色往主光那边倾斜了多少"判断，不按法线和光的夹角：画出来的角色法线大多朝镜头，只看夹角的话，光不在侧面时她会整个落在一边。
  - `FISH_TOON`：`edge` 交界位置（-0.05，略偏亮面）、`soft` 交界宽度（0.015，基本是硬边）、`shadow` 暗面乘的颜色（偏冷的紫）。
- 没有法线的动画保持原来的光照。她没有直接高光（手绘角色，而且边缘法线背对镜头时高光会算爆）。
- 调试：`__fish.normals(k)` 调法线强度（0 = 原来的平光），`__fish.normalFile("new_idle_n.webp")` 给当前动画换一张法线图，`__fish.light` 是她的光照参数，`__fish.freeze()` 让她停在当前帧、不再自己动，`__fish.tick()` 在页面暂停（窗口在后台）时手动跑一次更新。

提示词在 `scripts/fish_h3.py`（`MINIMAL` / `STAY` / `END` / `VIEW`）。每段的首尾帧和依赖关系在 `scripts/fish_batch.py` 的 `JOBS`。这一轮 32 段 + 之前 4 段，按价格计算约 ¥100（国内站）。
