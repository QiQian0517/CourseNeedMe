# Mac 安全验证指南

[返回安装与使用](../README.md#安装与使用) · [前往 GitHub Releases](https://github.com/QiQian0517/CourseNeedMe/releases)

如果 Mac 提示 Apple 无法验证 CourseNeedMe 是否包含恶意软件，请先核对下载来源。v2.0.0 使用临时签名，未经 Apple 公证，因此即使安装包完整，首次启动也可能被拦截。以下步骤适用于 Apple 芯片和 Intel Mac。

> [!WARNING]
> 如果系统明确提示应用**已损坏**、**将损坏电脑**或**检测到恶意软件**，请停止操作，不要点「仍要打开」。如果校验值不一致，也请删除该安装包并从发布页重新下载。

## 1. 核对安装包

从上方发布页找到你下载的版本，打开该版本的 `SHA256SUMS.txt`。在「终端」中输入 `shasum -a 256`，再输入一个空格，把下载的 DMG 文件拖进终端窗口，按回车。

将输出的 64 位校验值与**同名文件**那一行逐位对照。Apple 芯片对应 `mac-arm64.dmg`，Intel 对应 `mac-x64.dmg`。校验一致只能说明文件与发布页提供的版本一致。请仅在信任来源时继续。

## 2. 找到「仍要打开」

1. 打开 DMG，把 CourseNeedMe 拖入「应用程序」（Applications）。如果已经安装，直接从「应用程序」双击 CourseNeedMe。
2. 如果看到无法验证的提示，点「完成」（Done），保留应用。
3. 打开左上角苹果菜单 → **系统设置（System Settings）→ 隐私与安全性（Privacy & Security）**，向下滚动到 **安全性（Security）**。
4. 找到写有 **CourseNeedMe** 的一行，点右侧的 **仍要打开（Open Anyway）**。无需更改上方的「允许从以下位置下载的 App」。

![英文系统实拍：左侧选中 Privacy & Security，右侧 CourseNeedMe 被拦截提示旁显示 Open Anyway](mac-open-anyway.png)

## 3. 确认打开

再次核对弹窗里的应用名称，点「打开」（Open）或「仍要打开」（Open Anyway）。如果系统要求验证，请使用触控 ID 或 Mac 登录密码。系统会为这款应用记录例外，以后通常可以直接双击打开。

![中文操作示意图：从应用程序启动，在隐私与安全性中选择仍要打开，最后确认](mac-security-steps.png)

## 找不到按钮？

「仍要打开」仅在尝试启动应用后约一小时内可用。重新双击「应用程序」里的 CourseNeedMe，再回到「隐私与安全性」查看。如果 Mac 由学校或单位管理，这项设置可能受限，请联系管理员。

参考 Apple 官方说明：[在 Mac 上安全地打开 App](https://support.apple.com/zh-cn/102445) · [打开来自未知开发者的 Mac App](https://support.apple.com/zh-cn/guide/mac-help/mh40616/mac)
