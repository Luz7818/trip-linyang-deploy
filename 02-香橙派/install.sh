#!/usr/bin/env bash
# TRIP 车辆密度与拥堵观测守护 - 香橙派(openEuler)一键安装
# 用法: 把整个部署包放到 /home/HwHiAiUser/deploy/ 后执行  bash install.sh
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SVC_NAME=trip-detect
RUN_USER="${SUDO_USER:-$(id -un)}"

echo "=============================================="
echo " TRIP 车辆密度与拥堵观测守护 安装"
echo " 部署目录: $DIR"
echo " 运行用户: $RUN_USER"
echo "=============================================="

read -r -p "python解释器路径 [python3]: " PY
PY="${PY:-python3}"
if ! command -v "$PY" >/dev/null 2>&1; then
    echo "错误: 找不到 $PY,请输入绝对路径(如 /usr/bin/python3 或虚拟环境/bin/python)"
    exit 1
fi

if "$PY" -c "import ultralytics" 2>/dev/null; then
    echo "[OK] ultralytics 可用"
else
    echo "[警告] $PY 无法 import ultralytics"
    read -r -p "仍要继续安装吗? 服务会反复重试直至装好依赖 [y/N]: " ans
    case "$ans" in y|Y) ;; *) echo "已取消"; exit 1;; esac
fi

WEIGHTS=$("$PY" - "$DIR/config.json" <<'EOF'
import json,sys
print(json.load(open(sys.argv[1],encoding="utf-8"))["weights"])
EOF
)
if [ ! -f "$WEIGHTS" ]; then
    echo "[错误] 缺少COCO车辆检测权重: $WEIGHTS"
    echo "       请把部署包中的 yolo11n.pt 保留在 $DIR/yolo11n.pt 后重新安装。"
    exit 1
fi
echo "[OK] 车辆检测权重存在: $WEIGHTS"

mkdir -p "$DIR/screenshot" "$DIR/output" "$DIR/yolo_output" "$DIR/logs"

SVC=/etc/systemd/system/${SVC_NAME}.service
SUDO=""
if [ "$(id -u)" -ne 0 ]; then SUDO="sudo"; fi

$SUDO sed -e "s|__USER__|$RUN_USER|g" \
          -e "s|__DIR__|$DIR|g" \
          -e "s|__PYTHON__|$PY|g" \
          "$DIR/trip-detect.service" > /tmp/${SVC_NAME}.service
$SUDO mv /tmp/${SVC_NAME}.service "$SVC"

for path in "$DIR/cleanup_storage.py" "$DIR/trip-cleanup.service" "$DIR/trip-cleanup.timer"; do
    if [ ! -f "$path" ]; then
        echo "错误: 缺少自动清理文件 $path"
        exit 1
    fi
done
$SUDO sed -e "s|__USER__|$RUN_USER|g" \
          -e "s|__DIR__|$DIR|g" \
          -e "s|__PYTHON__|$PY|g" \
          "$DIR/trip-cleanup.service" > /tmp/trip-cleanup.service
$SUDO mv /tmp/trip-cleanup.service /etc/systemd/system/trip-cleanup.service
$SUDO cp "$DIR/trip-cleanup.timer" /etc/systemd/system/trip-cleanup.timer

$SUDO systemctl daemon-reload
$SUDO systemctl enable --now ${SVC_NAME} >/dev/null 2>&1 || true
$SUDO systemctl enable --now trip-cleanup.timer >/dev/null 2>&1 || true
sleep 2
echo "----------------------------------------------"
systemctl --no-pager -l status ${SVC_NAME} | head -12 || true
echo "----------------------------------------------"
echo "安装完成。"
echo "  实时日志:  journalctl -u ${SVC_NAME} -f"
echo "  单轮联调:  $PY $DIR/detect_daemon.py --config $DIR/config.json --once"
echo "  停止服务:  $SUDO systemctl stop ${SVC_NAME}"
echo "  清理计时器: systemctl status trip-cleanup.timer"
