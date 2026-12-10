/* 自动生成，勿手改。重新生成：node tools/gen-mock.js */
(function (M) {
  M.plans = {
 "note": "方案台账由接口层从事件 + 操作记录实时推导，不单独存快照，避免与操作记录不一致。",
 "exportColumns": [
  {
   "key": "eventId",
   "label": "事件编号"
  },
  {
   "key": "planId",
   "label": "方案编号"
  },
  {
   "key": "status",
   "label": "业务状态"
  },
  {
   "key": "cameraId",
   "label": "球机"
  },
  {
   "key": "stake",
   "label": "桩号"
  },
  {
   "key": "travelDirection",
   "label": "行车方向"
  },
  {
   "key": "actionCount",
   "label": "区间数"
  },
  {
   "key": "minSpeedKmh",
   "label": "最低限速(km/h)"
  },
  {
   "key": "maxSpeedKmh",
   "label": "最高限速(km/h)"
  },
  {
   "key": "combinedScore",
   "label": "综合得分"
  },
  {
   "key": "createdAt",
   "label": "生成时间"
  },
  {
   "key": "dispatchedAt",
   "label": "下发时间"
  },
  {
   "key": "operator",
   "label": "操作人"
  }
 ]
};
})(window.TRIP_MOCK = window.TRIP_MOCK || {});
