本目录存放 Windows 10/11 (64位) 离线运行环境，请勿删除，移动子目录时请一并携带。

1. python\
   - 组件：Python 3.13.17 Windows embeddable package (64-bit, amd64)
   - 来源：https://www.python.org/ftp/python/3.13.17/python-3.13.17-embed-amd64.zip
   - SHA-256：9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38
   - 说明：已内置 vcruntime140.dll、vcruntime140_1.dll 及完整标准库，无需安装或配置 PATH。

2. winscp\
   - 组件：WinSCP 6.7.2 Portable executables
   - 来源：https://winscp.net/eng/downloads.php
   - SHA-256：003abeb70e01674b3b817e0df748f5d431950cdc05c69f93908fa6ad5a716fd9
   - 说明：免安装便携版；双击根目录“打开-WinSCP配置会话.bat”后，会话配置将保存在 winscp\WinSCP.ini 中。
     若本机此前已安装系统版 WinSCP 且保存了会话（且本目录尚无 WinSCP.ini），脚本会优先兼容沿用系统会话。

3. ollama\（可选自行放入）
   - 若不想在目标机运行 Ollama 安装包，可将 Windows 64 位 Ollama 便携文件（含 ollama.exe）放入 runtime\ollama\，
     安装脚本会自动优先识别。模型 qwen3.5:4b-q4_K_M 体积较大，请按根目录《Windows离线部署说明.md》离线拷贝。
