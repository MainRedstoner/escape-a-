# 对话框头像

这两张图改编自本机安装的 `@deepseek-harness-tui/dsh-tui` **0.20.0** 的像素立绘
（作者 chimney / ccch1mneyyy，仓库 <https://github.com/ccch1mneyyy/dsh-TUI>）：

- `deepseek.png` ← `assets/whale-girl/whale-girl.png`（DeepSeek 鲸鱼娘）
- `claude.png` ← `assets/claude-girl/claude-girl.png`（Claude 橙发女孩）

处理方式：裁掉透明边、居中成正方形、LANCZOS 缩到 **144×144**（CSS 显示 76px / 触屏 58px，
2× 够用），PNG 优化后共约 66 KB。这属于对原图的修改 / 再分发。游戏运行时只读本地文件，
没有网络请求，`file://` 直开可用。

## 授权

- 上游包的 `package.json` 写明 `"license": "MIT"`；包根目录的 `LICENSE` 是标准 MIT 文本
  （`Copyright (c) 2026, chimney (ccch1mneyyy)`）；README 的 License 一节也指向该文件。
  原包 LICENSE 已原样保存在同目录 [`LICENSE-dsh-tui`](LICENSE-dsh-tui)。
- 本仓库本身也是 MIT（见根目录 `LICENSE`）。按 MIT 的要求，这两张改编图再分发时保留
  上述版权声明与许可文本。
- 核对范围：上游包的 `assets/whale-girl/` 与 `assets/claude-girl/` 里只有 PNG，没有单独的
  素材许可文件；包内自带「非官方同人」说明的是**另一个未使用**的 `assets/whaleGirl/`
  与 `assets/deepy/` 素材包。若以后上游为立绘补充了单独的授权条款，以那份条款为准。

重做头像时把源图路径改成自己的，跑一遍同样的裁剪 / 缩放即可；不要把它们塞进世界快照
（`game/src/ui.js` 的 `TALKERS` 只存路径和显示名）。
