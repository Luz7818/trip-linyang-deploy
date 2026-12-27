本目录存放 Windows 10/11 (64位) 离线运行环境，请勿删除，移动子目录时请一并携带。

1. python\
   - 组件：Python 3.13.17 Windows embeddable package (64-bit, amd64)
   - 来源：https://www.python.org/ftp/python/3.13.17/python-3.13.17-embed-amd64.zip
   - SHA-256：9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38
   - 说明：已内置 vcruntime140.dll、vcruntime140_1.dll、vcomp140.dll、msvcp140.dll、msvcp140_1.dll、concrt140.dll
     及完整标准库，无需安装或配置 PATH。
   - python313._pth 已放开 import site 并加入 Lib\site-packages，用于加载下列预装第三方包。
   - 预装第三方包（Lib\site-packages，供「前端」控制面的 DXcam 实时视频流使用；均为 PyPI 官方轮子，
     轮子 SHA-256 已与 PyPI 核对；已剔除 tests、__pycache__ 与 pip 启动器，合计约 178 MB）：
       dxcam 0.3.0                        dxcam-0.3.0-cp313-cp313-win_amd64.whl
         SHA-256：d3de4d64e6d85a4c3c5b869dd35eba82d4784e5b6c4b1703e0cb09da14be9575
       opencv-python-headless 5.1.0.95    opencv_python_headless-5.1.0.95-cp37-abi3-win_amd64.whl
         SHA-256：2fd11ce2e88feb28869ad5762a31546ce0062e7c55c130c425ccd3918a19e4fa
         说明：dxcam 0.3.0 的默认处理器依赖 cv2，缺少时抓帧会报 No module named 'cv2'，必须与 dxcam 一并预装；
              其 cv2\cv2.pyd 约 86 MB，超过 GitHub 50 MB 警告线（低于 100 MB 硬限制），推送时会出现一条警告。
       numpy 2.5.5                        numpy-2.5.5-cp313-cp313-win_amd64.whl
         SHA-256：e0608d1585557b68dcb6a70a41654f7536567960afad79d91752d2863b242b68
       comtypes 1.5.1                     comtypes-1.5.1-py3-none-any.whl
         SHA-256：364728c248bab2e5306739b008cebd203fc4d8293c5e3fc70d418e72a6c51be7
       Pillow 13.0.0                      pillow-13.0.0-cp313-cp313-win_amd64.whl
         SHA-256：9dda0788a9932776a75d8bcc020076edc308ce2508b51f6739a45e3158b3fc42
   - vcomp140.dll（Microsoft Visual C++ 2015-2022 OpenMP 运行库 14.50.35719.0，取自开发机 System32）：
     供 dxcam 的 numpy 内核扩展加载；全新 Windows 未安装 VC++ Redistributable 时缺少它，加载会弹出系统错误框。
       SHA-256：31af29c03643f8396a6f26bcd601c6369d26493d7d78b714827ab2801bd284c7
   - msvcp140.dll / msvcp140_1.dll / concrt140.dll（Microsoft Visual C++ 2015-2022 C++ 运行库 14.50.35719.0，
     取自开发机 64 位 System32，PE 头均为 0x8664）：作为未安装 VC++ Redistributable 环境的兜底一并内置。
     导入表审计（含延迟加载）与运行期模块枚举显示，当前包内模块均未按名引用这三个文件
     （numpy 使用 numpy.libs 内自带的改名副本 msvcp140-a4c2229b….dll，cv2.pyd 静态链接运行库），故不影响现有功能；
     三者自身依赖的 msvcp140.dll / vcruntime140.dll / vcruntime140_1.dll 均已随包内置。
       SHA-256：msvcp140.dll    def46aa6a8f72f27bafac0c43334419486a4d1dcdb6c479a8ef7034b3e1fa4cb
       SHA-256：msvcp140_1.dll  2dd670f874562fbdca5b022df1943d70a57ba91fde559280e3a1daebe4db2380
       SHA-256：concrt140.dll   b2faf3b85b23c840b654e57d5497a0ad31acd02fb01856cad4725a1715d5f78e
   - 重装或升级上述依赖的方法见「前端\DXCAM实时流升级说明.md」（安装命令只允许写在文档里，不得写入 .py）。

2. winscp\
   - 组件：WinSCP 6.7.2 Portable executables
   - 来源：https://winscp.net/eng/downloads.php
   - SHA-256：003abeb70e01674b3b817e0df748f5d431950cdc05c69f93908fa6ad5a716fd9
   - 说明：免安装便携版；双击根目录“打开-WinSCP配置会话.bat”后，会话配置将保存在 winscp\WinSCP.ini 中。
     若本机此前已安装系统版 WinSCP 且保存了会话（且本目录尚无 WinSCP.ini），脚本会优先兼容沿用系统会话。

3. ollama\（可选自行放入）
   - 若不想在目标机运行 Ollama 安装包，可将 Windows 64 位 Ollama 便携文件（含 ollama.exe）放入 runtime\ollama\，
     安装脚本会自动优先识别。模型 qwen3.5:4b-q4_K_M 体积较大，请按根目录《Windows离线部署说明.md》离线拷贝。
