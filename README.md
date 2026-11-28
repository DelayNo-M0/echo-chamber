# ECHO CHAMBER

**回声暗室**

一款以声音探测场景的桌面网页第一人称游戏。借助脚步、环境声和枪声辨认几乎全黑的会议室，找到正在振动的手机并撤离。

[在线试玩](https://delayno-m0.github.io/echo-chamber/)

## 游玩

使用支持 WebGL 的桌面浏览器，建议佩戴耳机。首次游玩可直接进入「教程」。拾取手机并返回主菜单后解锁「开始游戏」。正式关默认难度为「标准」。教程进度、成就和个人排行榜保存在当前浏览器。

菜单会尝试自动播放音乐。浏览器要求先与网页交互时，可按 Tab 或点击播放器的播放键。

### 默认操作

| 按键 | 功能 |
| --- | --- |
| W、A、S、D | 移动 |
| 鼠标移动或方向键 | 调整视角 |
| 按住 Shift | 静步 |
| 按住 Q 或 E | 向左或向右探头 |
| 鼠标左键 | 开火 |
| 鼠标右键 | 开镜 |
| F | 开门或拾取 |
| V | 近距离处决 |
| Esc | 暂停 |

设置里可以修改键位，并分别调节腰射和举镜的灵敏度与垂直视野（FOV）。教程地面的操作提示会随键位更新。

## 本地运行

在仓库根目录启动静态服务器。已安装 Python 时，可运行 `python -m http.server 8000`，再用浏览器打开首页。[本地地址](http://localhost:8000/)

游戏使用原生 JavaScript、WebGL 和 Web Audio，渲染、声学计算和存档都在浏览器内完成。

## 灵感与素材

设计灵感来自《疾速追杀4》和《迈阿密热线》。部分枪声、脚步、车辆及武器操作音使用 Fab 音效素材。

木门开合与通话低语使用下列 Freesound 录音，来源页均标注为 CC0。

- 木门开合。[Wooden door open-close · Ryding](https://freesound.org/people/Ryding/sounds/125958/)
- 低语。[gibberish mumbling and whispering.aif · frosthardr](https://freesound.org/people/frosthardr/sounds/346638/)
- 含混通话。[Incoherent Talking · Beetlemuse](https://freesound.org/people/Beetlemuse/sounds/530220/)
