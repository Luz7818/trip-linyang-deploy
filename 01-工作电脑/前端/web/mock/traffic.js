/* 自动生成，勿手改。重新生成：node tools/gen-mock.js */
(function (M) {
  M.traffic = {
 "overview": {
  "asOf": "2026-12-07 20:15:03",
  "corridors": [
   {
    "corridorId": "hangzhou_side_nanjing_bound",
    "carriageway": "杭州侧",
    "travelDirection": "南京方向",
    "level": "medium",
    "onlineCameras": 6,
    "totalCameras": 6,
    "cameras": [
     {
      "cameraId": "G25-K2104+150-NJ",
      "stake": "K2104+150",
      "heuristicLevel": "medium",
      "meanVehicleCount": 15.5,
      "stationaryRatio": 0.54,
      "flowVehPerHourPerDirection": 1537.4,
      "flowStatus": "estimated",
      "updatedAt": "2026-12-07 20:14:10"
     },
     {
      "cameraId": "G25-K2105+628-NJ",
      "stake": "K2105+628",
      "heuristicLevel": "medium",
      "meanVehicleCount": 15.667,
      "stationaryRatio": 0.58,
      "flowVehPerHourPerDirection": 1181.3,
      "flowStatus": "estimated",
      "updatedAt": "2026-12-07 20:14:40"
     },
     {
      "cameraId": "G25-K2105+735-NJ",
      "stake": "K2105+735",
      "heuristicLevel": "medium",
      "meanVehicleCount": 15.25,
      "stationaryRatio": 0.66,
      "flowVehPerHourPerDirection": null,
      "flowStatus": "unknown",
      "updatedAt": "2026-12-07 20:14:40"
     },
     {
      "cameraId": "G25-K2106+250-NJ",
      "stake": "K2106+250",
      "heuristicLevel": "medium",
      "meanVehicleCount": 11.417,
      "stationaryRatio": 0.44,
      "flowVehPerHourPerDirection": null,
      "flowStatus": "unknown",
      "updatedAt": "2026-12-07 20:14:40"
     },
     {
      "cameraId": "G25-K2107+000-NJ",
      "stake": "K2107+000",
      "heuristicLevel": "medium",
      "meanVehicleCount": 9.833,
      "stationaryRatio": 0.38,
      "flowVehPerHourPerDirection": 1144.9,
      "flowStatus": "estimated",
      "updatedAt": "2026-12-07 20:07:02"
     },
     {
      "cameraId": "G25-K2107+620-NJ",
      "stake": "K2107+620",
      "heuristicLevel": "medium",
      "meanVehicleCount": 9.75,
      "stationaryRatio": 0.41,
      "flowVehPerHourPerDirection": 962.6,
      "flowStatus": "estimated",
      "updatedAt": "2026-12-07 19:42:05"
     }
    ]
   },
   {
    "corridorId": "nanjing_side_hangzhou_bound",
    "carriageway": "南京侧",
    "travelDirection": "杭州方向",
    "level": "heavy",
    "onlineCameras": 7,
    "totalCameras": 8,
    "cameras": [
     {
      "cameraId": "G25-K2104+890-HZ",
      "stake": "K2104+890",
      "heuristicLevel": "light",
      "meanVehicleCount": 5.167,
      "stationaryRatio": 0.18,
      "flowVehPerHourPerDirection": 1567.9,
      "flowStatus": "estimated",
      "updatedAt": "2026-12-07 19:58:30"
     },
     {
      "cameraId": "G25-K2106+580-HZ",
      "stake": "K2106+580",
      "heuristicLevel": "light",
      "meanVehicleCount": 6.5,
      "stationaryRatio": 0.31,
      "flowVehPerHourPerDirection": null,
      "flowStatus": "unknown",
      "updatedAt": "2026-12-07 19:58:30"
     },
     {
      "cameraId": "G25-K2107+250-HZ",
      "stake": "K2107+250",
      "heuristicLevel": "medium",
      "meanVehicleCount": 15.75,
      "stationaryRatio": 0.54,
      "flowVehPerHourPerDirection": 1185.4,
      "flowStatus": "estimated",
      "updatedAt": "2026-12-07 20:12:40"
     },
     {
      "cameraId": "G25-K2108+000-HZ",
      "stake": "K2108+000",
      "heuristicLevel": "heavy",
      "meanVehicleCount": 21.25,
      "stationaryRatio": 0.84,
      "flowVehPerHourPerDirection": null,
      "flowStatus": "unknown",
      "updatedAt": "2026-12-07 20:12:40"
     },
     {
      "cameraId": "G25-K2108+410-HZ",
      "stake": "K2108+410",
      "heuristicLevel": "heavy",
      "meanVehicleCount": 19.667,
      "stationaryRatio": 0.69,
      "flowVehPerHourPerDirection": 1455.2,
      "flowStatus": "estimated",
      "updatedAt": "2026-12-07 20:12:40"
     },
     {
      "cameraId": "G25-K2108+895-HZ",
      "stake": "K2108+895",
      "heuristicLevel": null,
      "meanVehicleCount": null,
      "stationaryRatio": null,
      "flowVehPerHourPerDirection": null,
      "flowStatus": "unknown",
      "updatedAt": "2026-12-07 19:58:12"
     },
     {
      "cameraId": "G25-K2109+380-HZ",
      "stake": "K2109+380",
      "heuristicLevel": null,
      "meanVehicleCount": null,
      "stationaryRatio": null,
      "flowVehPerHourPerDirection": null,
      "flowStatus": "unknown",
      "updatedAt": "2026-12-07 20:15:00"
     },
     {
      "cameraId": "G25-K2109+800-HZ",
      "stake": "K2109+800",
      "heuristicLevel": null,
      "meanVehicleCount": null,
      "stationaryRatio": null,
      "flowVehPerHourPerDirection": null,
      "flowStatus": "unknown",
      "updatedAt": "2026-12-07 20:15:00"
     }
    ]
   }
  ],
  "alerts": [
   {
    "type": "camera_offline",
    "cameraIds": [
     "G25-K2108+895-HZ"
    ],
    "message": "G25-K2108+895-HZ 离线，涉及的 3 组三球机无法成组"
   },
   {
    "type": "flow_uncalibrated",
    "cameraIds": [
     "G25-K2105+735-NJ",
     "G25-K2106+250-NJ",
     "G25-K2106+580-HZ",
     "G25-K2108+000-HZ"
    ],
    "message": "全部 14 台球机均未做计数线标定；其中 4 台当前无流量估计，SUMO 验证将直接中止（下方明细即这 4 台）"
   }
  ]
 },
 "observations": [
  {
   "caseId": "group_3d414a2c3c560104",
   "generatedAt": "2026-12-07 20:03:12",
   "captureMinuteEpoch": 29944083,
   "camera": {
    "cameraId": "G25-K2105+628-NJ",
    "stake": "K2105+628"
   },
   "carriageway": "杭州侧",
   "travelDirection": "南京方向",
   "captureSpanS": 58.94,
   "aggregate": {
    "heuristicLevel": "heavy",
    "meanVehicleCount": 20.667,
    "stationaryRatio": 0.82
   },
   "flowStatus": "estimated",
   "flowVehPerHourPerDirection": 1695.7,
   "linkedEventId": "EVT-001",
   "outcome": "final_selected"
  },
  {
   "caseId": "group_2d4302b52874f1ad",
   "generatedAt": "2026-12-07 19:42:05",
   "captureMinuteEpoch": 29944062,
   "camera": {
    "cameraId": "G25-K2107+000-NJ",
    "stake": "K2107+000"
   },
   "carriageway": "杭州侧",
   "travelDirection": "南京方向",
   "captureSpanS": 58.56,
   "aggregate": {
    "heuristicLevel": "medium",
    "meanVehicleCount": 13.25,
    "stationaryRatio": 0.63
   },
   "flowStatus": "estimated",
   "flowVehPerHourPerDirection": 1125,
   "linkedEventId": "EVT-002",
   "outcome": "final_no_safe_plan"
  },
  {
   "caseId": "group_7fd1c2ddce82b945",
   "generatedAt": "2026-12-07 20:14:40",
   "captureMinuteEpoch": 29944094,
   "camera": {
    "cameraId": "G25-K2105+735-NJ",
    "stake": "K2105+735"
   },
   "carriageway": "杭州侧",
   "travelDirection": "南京方向",
   "captureSpanS": 58.03,
   "aggregate": {
    "heuristicLevel": "medium",
    "meanVehicleCount": 15.25,
    "stationaryRatio": 0.66
   },
   "flowStatus": "estimated",
   "flowVehPerHourPerDirection": 1181.3,
   "linkedEventId": "EVT-003",
   "outcome": "suppressed_duplicate"
  },
  {
   "caseId": "group_6d5c645aa027bd86",
   "generatedAt": "2026-12-07 19:58:30",
   "captureMinuteEpoch": 29944078,
   "camera": {
    "cameraId": "G25-K2106+580-HZ",
    "stake": "K2106+580"
   },
   "carriageway": "南京侧",
   "travelDirection": "杭州方向",
   "captureSpanS": 57.83,
   "aggregate": {
    "heuristicLevel": "light",
    "meanVehicleCount": 6.5,
    "stationaryRatio": 0.31
   },
   "flowStatus": "estimated",
   "flowVehPerHourPerDirection": 1487.1,
   "linkedEventId": "EVT-004",
   "outcome": "light_no_control"
  },
  {
   "caseId": "group_212a4b84112dbb0b",
   "generatedAt": "2026-12-07 20:05:10",
   "captureMinuteEpoch": 29944085,
   "camera": {
    "cameraId": "G25-K2105+735-NJ",
    "stake": "K2105+735"
   },
   "carriageway": "杭州侧",
   "travelDirection": "南京方向",
   "captureSpanS": 57.93,
   "aggregate": {
    "heuristicLevel": "medium",
    "meanVehicleCount": 14.833,
    "stationaryRatio": 0.66
   },
   "flowStatus": "estimated",
   "flowVehPerHourPerDirection": 1396.8,
   "linkedEventId": "EVT-005A",
   "outcome": "final_selected"
  },
  {
   "caseId": "group_e822b8caed4fbb37",
   "generatedAt": "2026-12-07 20:07:02",
   "captureMinuteEpoch": 29944087,
   "camera": {
    "cameraId": "G25-K2106+250-NJ",
    "stake": "K2106+250"
   },
   "carriageway": "杭州侧",
   "travelDirection": "南京方向",
   "captureSpanS": 60.68,
   "aggregate": {
    "heuristicLevel": "medium",
    "meanVehicleCount": 12.167,
    "stationaryRatio": 0.57
   },
   "flowStatus": "estimated",
   "flowVehPerHourPerDirection": 1263.2,
   "linkedEventId": "EVT-005B",
   "outcome": "final_selected"
  },
  {
   "caseId": "group_b4263363a0990c3d",
   "generatedAt": "2026-12-07 20:12:40",
   "captureMinuteEpoch": 29944092,
   "camera": {
    "cameraId": "G25-K2108+000-HZ",
    "stake": "K2108+000"
   },
   "carriageway": "南京侧",
   "travelDirection": "杭州方向",
   "captureSpanS": 58.98,
   "aggregate": {
    "heuristicLevel": "heavy",
    "meanVehicleCount": 21.25,
    "stationaryRatio": 0.84
   },
   "flowStatus": "estimated",
   "flowVehPerHourPerDirection": 1455.2,
   "linkedEventId": "EVT-005C",
   "outcome": "awaiting_validation"
  },
  {
   "caseId": "group_f89ee3a217a0d496",
   "generatedAt": "2026-12-07 19:35:12",
   "captureMinuteEpoch": 29944055,
   "camera": {
    "cameraId": "G25-K2107+250-HZ",
    "stake": "K2107+250"
   },
   "carriageway": "南京侧",
   "travelDirection": "杭州方向",
   "captureSpanS": 62.43,
   "aggregate": {
    "heuristicLevel": "heavy",
    "meanVehicleCount": 19.583,
    "stationaryRatio": 0.79
   },
   "flowStatus": "unknown",
   "flowVehPerHourPerDirection": null,
   "linkedEventId": "EVT-007",
   "outcome": "blocked"
  },
  {
   "caseId": "group_6b9666885eea92e5",
   "generatedAt": "2026-12-07 19:30:05",
   "captureMinuteEpoch": 29944050,
   "camera": {
    "cameraId": "G25-K2106+580-HZ",
    "stake": "K2106+580"
   },
   "carriageway": "南京侧",
   "travelDirection": "杭州方向",
   "captureSpanS": 58.85,
   "aggregate": {
    "heuristicLevel": "medium",
    "meanVehicleCount": 14.667,
    "stationaryRatio": 0.62
   },
   "flowStatus": "estimated",
   "flowVehPerHourPerDirection": 1319.4,
   "linkedEventId": "EVT-008",
   "outcome": "final_selected"
  },
  {
   "caseId": "group_c4006051d940bae9",
   "generatedAt": "2026-12-07 19:20:10",
   "captureMinuteEpoch": 29944040,
   "camera": {
    "cameraId": "G25-K2107+000-NJ",
    "stake": "K2107+000"
   },
   "carriageway": "杭州侧",
   "travelDirection": "南京方向",
   "captureSpanS": 61.17,
   "aggregate": {
    "heuristicLevel": "heavy",
    "meanVehicleCount": 20.083,
    "stationaryRatio": 0.78
   },
   "flowStatus": "estimated",
   "flowVehPerHourPerDirection": 1252.2,
   "linkedEventId": "EVT-009",
   "outcome": "blocked"
  },
  {
   "caseId": "group_43186875bb59a7a9",
   "generatedAt": "2026-12-07 18:52:20",
   "captureMinuteEpoch": 29944012,
   "camera": {
    "cameraId": "G25-K2106+250-NJ",
    "stake": "K2106+250"
   },
   "carriageway": "杭州侧",
   "travelDirection": "南京方向",
   "captureSpanS": 58.7,
   "aggregate": {
    "heuristicLevel": "medium",
    "meanVehicleCount": 14,
    "stationaryRatio": 0.61
   },
   "flowStatus": "estimated",
   "flowVehPerHourPerDirection": 1394.4,
   "linkedEventId": "EVT-010",
   "outcome": "final_selected"
  },
  {
   "caseId": "group_8b8a4994b0322f03",
   "generatedAt": "2026-12-07 20:14:10",
   "captureMinuteEpoch": 29944094,
   "camera": {
    "cameraId": "G25-K2105+628-NJ",
    "stake": "K2105+628"
   },
   "carriageway": "杭州侧",
   "travelDirection": "南京方向",
   "captureSpanS": 57.58,
   "aggregate": {
    "heuristicLevel": "medium",
    "meanVehicleCount": 14,
    "stationaryRatio": 0.59
   },
   "flowStatus": "estimated",
   "flowVehPerHourPerDirection": 1537.4,
   "linkedEventId": "EVT-011",
   "outcome": "blocked"
  },
  {
   "caseId": "group_offline_g25k2108895hz",
   "generatedAt": "2026-12-07 20:13:05",
   "captureMinuteEpoch": 29944093,
   "camera": {
    "cameraId": "G25-K2108+895-HZ",
    "stake": "K2108+895"
   },
   "carriageway": "南京侧",
   "travelDirection": "杭州方向",
   "captureSpanS": 0,
   "aggregate": null,
   "flowStatus": "unknown",
   "flowVehPerHourPerDirection": null,
   "linkedEventId": null,
   "outcome": "no_output",
   "outcomeReason": "事件球机 G25-K2108+895-HZ 离线，三球机不成组，未生成合并事件（缺少 downstream）",
   "spatial": [
    {
     "role": "upstream",
     "camera": {
      "cameraId": "G25-K2109+380-HZ",
      "stake": "K2109+380",
      "carriageway": "南京侧",
      "travelDirection": "杭州方向"
     },
     "cameraFolder": "K2109+380_南京侧_杭州方向",
     "firstFrameVehicleCount": 12,
     "captureSpanS": 57.4,
     "aggregate": {
      "meanVehicleCount": 12.4,
      "meanBoxOccupancy": 0.112,
      "stationaryRatio": 0.48,
      "heuristicLevel": "medium"
     },
     "flowStatus": "estimated",
     "frameCount": 12
    },
    {
     "role": "incident",
     "camera": {
      "cameraId": "G25-K2108+895-HZ",
      "stake": "K2108+895",
      "carriageway": "南京侧",
      "travelDirection": "杭州方向"
     },
     "cameraFolder": "K2108+895_南京侧_杭州方向",
     "firstFrameVehicleCount": 0,
     "captureSpanS": 0,
     "aggregate": null,
     "flowStatus": "unknown",
     "frameCount": 0
    }
   ]
  }
 ],
 "flows": [
  {
   "cameraId": "G25-K2104+150-NJ",
   "stake": "K2104+150",
   "capturedAt": "2026-12-07 20:14:10",
   "status": "estimated",
   "flowVehPerHourPerDirection": 1537.4,
   "crossings": null,
   "observationSpanS": null,
   "matchFraction": null,
   "reason": null
  },
  {
   "cameraId": "G25-K2104+890-HZ",
   "stake": "K2104+890",
   "capturedAt": "2026-12-07 19:58:30",
   "status": "estimated",
   "flowVehPerHourPerDirection": 1567.9,
   "crossings": null,
   "observationSpanS": null,
   "matchFraction": null,
   "reason": null
  },
  {
   "cameraId": "G25-K2105+628-NJ",
   "stake": "K2105+628",
   "capturedAt": "2026-12-07 20:14:40",
   "status": "estimated",
   "flowVehPerHourPerDirection": 1181.3,
   "crossings": null,
   "observationSpanS": null,
   "matchFraction": null,
   "reason": null
  },
  {
   "cameraId": "G25-K2105+735-NJ",
   "stake": "K2105+735",
   "capturedAt": "2026-12-07 20:14:40",
   "status": "unknown",
   "flowVehPerHourPerDirection": null,
   "crossings": null,
   "observationSpanS": null,
   "matchFraction": null,
   "reason": "缺少固定球机的计数线与行车图像方向标定"
  },
  {
   "cameraId": "G25-K2106+250-NJ",
   "stake": "K2106+250",
   "capturedAt": "2026-12-07 20:14:40",
   "status": "unknown",
   "flowVehPerHourPerDirection": null,
   "crossings": null,
   "observationSpanS": null,
   "matchFraction": null,
   "reason": "一分钟内有效跨线车辆少于10辆，外推每小时流量不稳定"
  },
  {
   "cameraId": "G25-K2106+580-HZ",
   "stake": "K2106+580",
   "capturedAt": "2026-12-07 19:58:30",
   "status": "unknown",
   "flowVehPerHourPerDirection": null,
   "crossings": null,
   "observationSpanS": null,
   "matchFraction": null,
   "reason": "缺少固定球机的计数线与行车图像方向标定"
  },
  {
   "cameraId": "G25-K2107+000-NJ",
   "stake": "K2107+000",
   "capturedAt": "2026-12-07 20:07:02",
   "status": "estimated",
   "flowVehPerHourPerDirection": 1144.9,
   "crossings": null,
   "observationSpanS": null,
   "matchFraction": null,
   "reason": null
  },
  {
   "cameraId": "G25-K2107+250-HZ",
   "stake": "K2107+250",
   "capturedAt": "2026-12-07 20:12:40",
   "status": "estimated",
   "flowVehPerHourPerDirection": 1185.4,
   "crossings": null,
   "observationSpanS": null,
   "matchFraction": null,
   "reason": null
  },
  {
   "cameraId": "G25-K2107+620-NJ",
   "stake": "K2107+620",
   "capturedAt": "2026-12-07 19:42:05",
   "status": "estimated",
   "flowVehPerHourPerDirection": 962.6,
   "crossings": null,
   "observationSpanS": null,
   "matchFraction": null,
   "reason": null
  },
  {
   "cameraId": "G25-K2108+000-HZ",
   "stake": "K2108+000",
   "capturedAt": "2026-12-07 20:12:40",
   "status": "unknown",
   "flowVehPerHourPerDirection": null,
   "crossings": null,
   "observationSpanS": null,
   "matchFraction": null,
   "reason": "缺少固定球机的计数线与行车图像方向标定"
  },
  {
   "cameraId": "G25-K2108+410-HZ",
   "stake": "K2108+410",
   "capturedAt": "2026-12-07 20:12:40",
   "status": "estimated",
   "flowVehPerHourPerDirection": 1455.2,
   "crossings": null,
   "observationSpanS": null,
   "matchFraction": null,
   "reason": null
  }
 ]
};
})(window.TRIP_MOCK = window.TRIP_MOCK || {});
