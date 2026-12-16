/* 自动生成，勿手改。重新生成：node tools/gen-mock.js */
(function (M) {
  M.agent = {
 "sessions": [
  {
   "sessionId": "sess-0001",
   "eventId": "EVT-001",
   "title": "EVT-001 · K2105+628 重度拥堵管控研判",
   "createdAt": "2026-12-07 20:04:40",
   "state": "active",
   "messages": [
    {
     "messageId": "msg-0001",
     "seq": 1,
     "role": "user",
     "createdAt": "2026-12-07 20:04:40",
     "content": "请分析 K2105+628 的拥堵并给出限速建议。",
     "attachments": [
      {
       "type": "image",
       "imageId": "img-incident-annotated-3"
      }
     ]
    },
    {
     "messageId": "msg-0002",
     "seq": 2,
     "role": "assistant",
     "createdAt": "2026-12-07 20:04:46",
     "card": {
      "title": "事件已受理",
      "intro": "已收到您提交的路网安全事件信息，系统正在调用 TRIP 路网安全智能体开展分析。",
      "conclusion": "",
      "metrics": [],
      "gradient": null,
      "steps": [
       {
        "stepNo": 1,
        "title": "根据异常图片给出管控建议",
        "state": "done",
        "defaultOpen": false,
        "summary": "已生成 3 个候选限速方案",
        "detail": "候选 1 保守平滑、候选 2 均衡梯度、候选 3 上游节流，限速档位均取 30.6 / 27.8 m/s。"
       },
       {
        "stepNo": 2,
        "title": "SUMO 仿真模拟管控，并给出反馈",
        "state": "running",
        "defaultOpen": false,
        "summary": "首轮验证进行中",
        "detail": "正在基于同一父快照对 3 个候选做 180 秒 SUMO 验证。"
       },
       {
        "stepNo": 3,
        "title": "根据反馈，给出最终管控建议",
        "state": "pending",
        "defaultOpen": true,
        "summary": "等待验证结果",
        "detail": ""
       }
      ]
     }
    },
    {
     "messageId": "msg-0003",
     "seq": 3,
     "role": "assistant",
     "createdAt": "2026-12-07 20:09:40",
     "card": {
      "title": "SUMO 验证完成",
      "intro": "首轮验证结果：PASS 1 / REVISE 1 / REJECT 1。",
      "conclusion": "",
      "metrics": [],
      "gradient": null,
      "steps": [
       {
        "stepNo": 1,
        "title": "根据异常图片给出管控建议",
        "state": "done",
        "defaultOpen": false,
        "summary": "已生成 3 个候选限速方案",
        "detail": "候选 1 保守平滑、候选 2 均衡梯度、候选 3 上游节流。"
       },
       {
        "stepNo": 2,
        "title": "SUMO 仿真模拟管控，并给出反馈",
        "state": "done",
        "defaultOpen": false,
        "summary": "PASS 1 / REVISE 1 / REJECT 1",
        "detail": "候选 2 排队增长 12.4 辆超过动态上限 9.8 辆，已请求大模型修订一次。"
       },
       {
        "stepNo": 3,
        "title": "根据反馈，给出最终管控建议",
        "state": "running",
        "defaultOpen": true,
        "summary": "大模型正在修订 candidate_2",
        "detail": ""
       }
      ]
     }
    },
    {
     "messageId": "msg-0004",
     "seq": 4,
     "role": "assistant",
     "createdAt": "2026-12-07 20:12:20",
     "card": {
      "title": "最终管控建议",
      "intro": "已根据 SUMO 反馈完成一次修订并复验。",
      "conclusion": "基于 3 段桩号区间的仿真结果，原控制策略在 K2105+628 附近减速梯度过大。改进策略把过渡区拉长，并在瓶颈区把限速下调至 27.8 m/s，形成从 30.6 m/s 平滑降至 27.8 m/s 的渐变梯度，以避免急刹车导致的追尾事故。",
      "metrics": [
       {
        "label": "初始限速",
        "value": "30.6 m/s"
       },
       {
        "label": "瓶颈区限速",
        "value": "27.8 m/s"
       },
       {
        "label": "约等于车速",
        "value": "100 km/h"
       },
       {
        "label": "关键瓶颈位置",
        "value": "K2105+628"
       },
       {
        "label": "桩号区间数",
        "value": "3 段"
       }
      ],
      "gradient": {
       "from": "30.6",
       "to": "27.8",
       "unit": "m/s"
      },
      "steps": [
       {
        "stepNo": 1,
        "title": "根据异常图片给出管控建议",
        "state": "done",
        "defaultOpen": false,
        "summary": "已生成 3 个候选限速方案",
        "detail": "候选 1 保守平滑、候选 2 均衡梯度、候选 3 上游节流。"
       },
       {
        "stepNo": 2,
        "title": "SUMO 仿真模拟管控，并给出反馈",
        "state": "done",
        "defaultOpen": false,
        "summary": "PASS 1 / REVISE 1 / REJECT 1",
        "detail": "候选 2 排队增长 12.4 辆超过动态上限 9.8 辆，已请求修订。"
       },
       {
        "stepNo": 3,
        "title": "根据反馈，给出最终管控建议",
        "state": "done",
        "defaultOpen": true,
        "summary": "已选出 candidate_2_rev1（综合得分 0.6484）",
        "detail": "修订方案把过渡区从 800 m 拉长到 1100 m，瓶颈区限速 27.8 m/s（约 100 km/h）。"
       }
      ]
     }
    }
   ]
  }
 ],
 "note": "智能体后端尚不存在，本模块为契约预留；mock 模式用脚本化回放实现。"
};
})(window.TRIP_MOCK = window.TRIP_MOCK || {});
