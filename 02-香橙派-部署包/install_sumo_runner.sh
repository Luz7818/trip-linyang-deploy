#!/usr/bin/env bash
# 在香橙派安装“大模型决策JSON -> TraCI -> 本机SUMO”常驻服务。
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RUN_USER="${SUDO_USER:-$(id -un)}"
PY="${1:-python3}"
SUDO=""
if [ "$(id -u)" -ne 0 ]; then SUDO="sudo"; fi

for path in \
    "$DIR/桩号决策链路/decision_watcher.py" \
    "$DIR/桩号决策链路/tot_candidate_runner.py" \
    "$DIR/桩号决策链路/tot_runtime_config.json" \
    "$DIR/桩号决策链路/traci_vsl_runner.py" \
    "$DIR/桩号决策链路/stake_mapper.py" \
    "$DIR/tot_sumo/pi_tot/simulation.py" \
    "$DIR/real_g25_scenario/real_g25.sumocfg"; do
    if [ ! -f "$path" ]; then
        echo "[失败] 缺少文件: $path"
        exit 1
    fi
done

if ! command -v sumo >/dev/null 2>&1; then
    echo "[失败] 找不到sumo命令，请先确认香橙派SUMO安装和PATH"
    exit 1
fi
if ! command -v "$PY" >/dev/null 2>&1; then
    echo "[失败] 找不到Python: $PY"
    exit 1
fi
if ! "$PY" -c "import traci, sumolib" >/dev/null 2>&1; then
    echo "[失败] $PY 无法import traci/sumolib"
    echo "可尝试: $PY -m pip install traci sumolib"
    exit 1
fi

mkdir -p "$DIR/yolo_output"
SERVICE=/etc/systemd/system/trip-sumo.service
$SUDO sed -e "s|__USER__|$RUN_USER|g" \
           -e "s|__DIR__|$DIR|g" \
           -e "s|__PYTHON__|$(command -v "$PY")|g" \
           "$DIR/trip-sumo.service" > /tmp/trip-sumo.service
$SUDO mv /tmp/trip-sumo.service "$SERVICE"
$SUDO systemctl daemon-reload
$SUDO systemctl enable --now trip-sumo

echo "[成功] trip-sumo服务已安装并启动"
echo "状态: systemctl status trip-sumo"
echo "日志: journalctl -u trip-sumo -f"
