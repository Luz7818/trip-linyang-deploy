/* 自动生成，勿手改。重新生成：node tools/gen-mock.js */
(function (M) {
  M.corridors = {
 "schemaVersion": "stake-map-v2",
 "road": "G25长深高速",
 "coordinateCalibration": {
  "method": "真实 WGS84 经纬度投影到 OSM G25 主线；每个方向采用一个已知球机作独立里程锚点，按道路里程 1:1 外推",
  "warning": "两个已知坐标离 OSM 车道中心约 104~118m，且两桩号坐标间距与桩号差不一致；新增实测坐标后应复核并改为多点标定",
  "control_points": [
   {
    "stake": "K2105+628",
    "corridor_id": "hangzhou_side_nanjing_bound",
    "real_wgs84_lon_lat": [
     119.237183,
     31.554553
    ],
    "network_xy": [
     4342.423813406029,
     3810.9196002320386
    ]
   },
   {
    "stake": "K2106+580",
    "corridor_id": "nanjing_side_hangzhou_bound",
    "real_wgs84_lon_lat": [
     119.235075,
     31.555569
    ],
    "network_xy": [
     4139.985114252311,
     3919.477057352662
    ]
   }
  ]
 },
 "items": [
  {
   "corridorId": "hangzhou_side_nanjing_bound",
   "carriageway": "杭州侧",
   "travelDirection": "南京方向",
   "stakeRange": [
    "K2097+290.5",
    "K2111+397.7"
   ],
   "totalLengthM": 14107.2,
   "netMetresPerStakeMetre": 1,
   "controlPoints": [
    {
     "stake": "K2105+628",
     "edge": "187874635",
     "edgeOffsetM": 834.966,
     "snapDistanceM": 118.309,
     "networkXY": [
      4342.423813406029,
      3810.9196002320386
     ]
    }
   ],
   "cameraIds": [
    "G25-K2104+150-NJ",
    "G25-K2105+628-NJ",
    "G25-K2105+735-NJ",
    "G25-K2106+250-NJ",
    "G25-K2107+000-NJ",
    "G25-K2107+620-NJ"
   ],
   "edges": [
    {
     "edge": "187874587",
     "lengthM": 2243.5,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874602",
     "lengthM": 40.2,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874644",
     "lengthM": 428.4,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874611",
     "lengthM": 39.8,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874658",
     "lengthM": 704.5,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874622",
     "lengthM": 79,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874664",
     "lengthM": 1011.5,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "1331644219",
     "lengthM": 271.6,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874640",
     "lengthM": 425.9,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874660",
     "lengthM": 1003.8,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "96850685",
     "lengthM": 269.5,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874610",
     "lengthM": 159.6,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874655",
     "lengthM": 759.2,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874627",
     "lengthM": 66,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874635",
     "lengthM": 1684.4,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "598939650",
     "lengthM": 114.9,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "598939651",
     "lengthM": 4805.3,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    }
   ],
   "corridorEdges": [
    "187874587",
    "187874602",
    "187874644",
    "187874611",
    "187874658",
    "187874622",
    "187874664",
    "1331644219",
    "187874640",
    "187874660",
    "96850685",
    "187874610",
    "187874655",
    "187874627",
    "187874635",
    "598939650",
    "598939651"
   ]
  },
  {
   "corridorId": "nanjing_side_hangzhou_bound",
   "carriageway": "南京侧",
   "travelDirection": "杭州方向",
   "stakeRange": [
    "K2098+007.5",
    "K2112+116.4"
   ],
   "totalLengthM": 14109,
   "netMetresPerStakeMetre": -1,
   "controlPoints": [
    {
     "stake": "K2106+580",
     "edge": "598939649",
     "edgeOffsetM": 629.088,
     "snapDistanceM": 103.859,
     "networkXY": [
      4139.985114252311,
      3919.477057352662
     ]
    }
   ],
   "cameraIds": [
    "G25-K2109+800-HZ",
    "G25-K2109+380-HZ",
    "G25-K2108+895-HZ",
    "G25-K2108+410-HZ",
    "G25-K2108+000-HZ",
    "G25-K2107+250-HZ",
    "G25-K2106+580-HZ",
    "G25-K2104+890-HZ"
   ],
   "edges": [
    {
     "edge": "187874634",
     "lengthM": 4790.3,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "598939648",
     "lengthM": 117.1,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "598939649",
     "lengthM": 1699.8,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874626",
     "lengthM": 62.8,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874654",
     "lengthM": 761.6,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874596",
     "lengthM": 160.4,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874650",
     "lengthM": 885.8,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "51998124",
     "lengthM": 381.9,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874633",
     "lengthM": 426.3,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "1331644220",
     "lengthM": 271.6,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874668",
     "lengthM": 1005.3,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874605",
     "lengthM": 80.1,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874657",
     "lengthM": 710.4,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874616",
     "lengthM": 39.9,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874646",
     "lengthM": 431.4,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874608",
     "lengthM": 40.6,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    },
    {
     "edge": "187874583",
     "lengthM": 2243.7,
     "entryStake": null,
     "exitStake": null,
     "laneIds": []
    }
   ],
   "corridorEdges": [
    "187874634",
    "598939648",
    "598939649",
    "187874626",
    "187874654",
    "187874596",
    "187874650",
    "51998124",
    "187874633",
    "1331644220",
    "187874668",
    "187874605",
    "187874657",
    "187874616",
    "187874646",
    "187874608",
    "187874583"
   ]
  }
 ]
};
})(window.TRIP_MOCK = window.TRIP_MOCK || {});
