'use strict';
/**
 * goeat 离线夹具：由 data/fixtures/*.json 原样内联（保持内容一致）。
 * 小程序端无 fs，故以 JS 模块形式导出；仅供 services/cloud.js 的 shim 内部使用。
 * 严禁在 pages/** 直接引用本文件（CONTRACT.md §1.3）。
 */

const merchants = {
  "code": 0,
  "data": {
    "total": 20,
    "list": [
      {
        "id": "m001",
        "name": "天印秘烤",
        "category": "烧烤",
        "scene": "吃什么",
        "distance": 820,
        "avgPrice": 88,
        "rating": 4.7,
        "status": "营业中",
        "image": "",
        "tags": [
          "夜宵",
          "碳火"
        ],
        "openHours": "17:00-02:00",
        "address": "石景山区八角路 12 号",
        "lat": 39.9042,
        "lng": 116.227,
        "reason": [
          "评分 4.7 高于商圈均值",
          "步行 10 分钟可达"
        ]
      },
      {
        "id": "m002",
        "name": "天泰快餐",
        "category": "快餐",
        "scene": "吃什么",
        "distance": 450,
        "avgPrice": 28,
        "rating": 4.3,
        "status": "营业中",
        "image": "",
        "tags": [
          "出餐快",
          "性价比"
        ],
        "openHours": "10:00-21:00",
        "address": "石景山区古城南路 5 号",
        "lat": 39.906,
        "lng": 116.222,
        "reason": [
          "人均 ¥28 低于预算",
          "步行 6 分钟可达"
        ]
      },
      {
        "id": "m003",
        "name": "西山会友中餐厅",
        "category": "中餐",
        "scene": "吃什么",
        "distance": 1500,
        "avgPrice": 95,
        "rating": 4.8,
        "status": "营业中",
        "image": "",
        "tags": [
          "聚会",
          "包间"
        ],
        "openHours": "11:00-22:00",
        "address": "石景山区西山大街 88 号",
        "lat": 39.91,
        "lng": 116.21,
        "reason": [
          "评分 4.8 口碑最佳",
          "有包间适合 3-5 人"
        ]
      },
      {
        "id": "m004",
        "name": "西山宴会厅",
        "category": "中餐",
        "scene": "聚会游",
        "distance": 2100,
        "avgPrice": 120,
        "rating": 4.6,
        "status": "即将营业",
        "image": "",
        "tags": [
          "宴请",
          "大厅"
        ],
        "openHours": "11:30-22:30",
        "address": "石景山区石景山路 66 号",
        "lat": 39.913,
        "lng": 116.205,
        "reason": [
          "适合多人聚会",
          "17:30 起营业"
        ]
      },
      {
        "id": "m005",
        "name": "站台小院",
        "category": "中餐",
        "scene": "吃什么",
        "distance": 980,
        "avgPrice": 65,
        "rating": 4.5,
        "status": "营业中",
        "image": "",
        "tags": [
          "庭院",
          "家常"
        ],
        "openHours": "11:00-21:30",
        "address": "石景山区站台路 3 号",
        "lat": 39.902,
        "lng": 116.23,
        "reason": [
          "庭院环境舒适",
          "人均适中"
        ]
      },
      {
        "id": "m006",
        "name": "山西刀削面",
        "category": "面",
        "scene": "吃什么",
        "distance": 320,
        "avgPrice": 22,
        "rating": 4.4,
        "status": "营业中",
        "image": "",
        "tags": [
          "面食",
          "老字号"
        ],
        "openHours": "09:00-21:00",
        "address": "石景山区古城东街 9 号",
        "lat": 39.9055,
        "lng": 116.224,
        "reason": [
          "步行 4 分钟最近",
          "价格实惠"
        ]
      },
      {
        "id": "m007",
        "name": "老张排骨饭",
        "category": "中餐",
        "scene": "吃什么",
        "distance": 1100,
        "avgPrice": 38,
        "rating": 4.2,
        "status": "营业中",
        "image": "",
        "tags": [
          "排骨饭",
          "工作餐"
        ],
        "openHours": "10:30-20:30",
        "address": "石景山区八角北路 18 号",
        "lat": 39.908,
        "lng": 116.228,
        "reason": [
          "评分稳定",
          "人均适中"
        ]
      },
      {
        "id": "m008",
        "name": "馥头房",
        "category": "中餐",
        "scene": "吃什么",
        "distance": 700,
        "avgPrice": 52,
        "rating": 4.6,
        "status": "营业中",
        "image": "",
        "tags": [
          "饺子",
          "手工"
        ],
        "openHours": "11:00-22:00",
        "address": "石景山区杨庄路 21 号",
        "lat": 39.901,
        "lng": 116.218,
        "reason": [
          "手工现做口碑好",
          "步行 9 分钟"
        ]
      },
      {
        "id": "m009",
        "name": "泉门双缘熟食",
        "category": "熟食",
        "scene": "吃什么",
        "distance": 560,
        "avgPrice": 35,
        "rating": 4.1,
        "status": "营业中",
        "image": "",
        "tags": [
          "熟食",
          "外带"
        ],
        "openHours": "08:00-20:00",
        "address": "石景山区古城西街 7 号",
        "lat": 39.907,
        "lng": 116.22,
        "reason": [
          "适合外带",
          "价格实惠"
        ]
      },
      {
        "id": "m010",
        "name": "晋小艺刀削面",
        "category": "面",
        "scene": "吃什么",
        "distance": 1300,
        "avgPrice": 25,
        "rating": 4.3,
        "status": "营业中",
        "image": "",
        "tags": [
          "面食",
          "快捷"
        ],
        "openHours": "10:00-22:00",
        "address": "石景山区苹果园路 15 号",
        "lat": 39.912,
        "lng": 116.215,
        "reason": [
          "人均 ¥25 性价比高",
          "口味稳定"
        ]
      },
      {
        "id": "m011",
        "name": "晋大碗刀削面",
        "category": "面",
        "scene": "吃什么",
        "distance": 1450,
        "avgPrice": 26,
        "rating": 4.2,
        "status": "营业中",
        "image": "",
        "tags": [
          "面食",
          "大份"
        ],
        "openHours": "10:00-21:00",
        "address": "石景山区苹果园南路 2 号",
        "lat": 39.914,
        "lng": 116.213,
        "reason": [
          "分量足",
          "价格实惠"
        ]
      },
      {
        "id": "m012",
        "name": "南松小吃店",
        "category": "小吃",
        "scene": "吃什么",
        "distance": 890,
        "avgPrice": 18,
        "rating": 4,
        "status": "营业中",
        "image": "",
        "tags": [
          "小吃",
          "早餐"
        ],
        "openHours": "07:00-19:00",
        "address": "石景山区南松路 11 号",
        "lat": 39.903,
        "lng": 116.226,
        "reason": [
          "人均最低",
          "步行 11 分钟"
        ]
      },
      {
        "id": "m013",
        "name": "石景山游乐园",
        "category": "乐园",
        "scene": "去哪玩",
        "distance": 2400,
        "avgPrice": 60,
        "rating": 4.5,
        "status": "营业中",
        "image": "",
        "tags": [
          "亲子",
          "游乐"
        ],
        "openHours": "09:00-18:00",
        "address": "石景山区石景山路 25 号",
        "lat": 39.916,
        "lng": 116.22,
        "reason": [
          "适合周末出游",
          "天气晴朗推荐"
        ]
      },
      {
        "id": "m014",
        "name": "八大处公园",
        "category": "公园",
        "scene": "去哪玩",
        "distance": 3800,
        "avgPrice": 10,
        "rating": 4.7,
        "status": "营业中",
        "image": "",
        "tags": [
          "登山",
          "古迹"
        ],
        "openHours": "08:00-17:00",
        "address": "石景山区八大处路 3 号",
        "lat": 39.92,
        "lng": 116.2,
        "reason": [
          "天气适合户外",
          "评分高"
        ]
      },
      {
        "id": "m015",
        "name": "喜隆多购物中心",
        "category": "购物",
        "scene": "去哪玩",
        "distance": 1700,
        "avgPrice": 80,
        "rating": 4.4,
        "status": "营业中",
        "image": "",
        "tags": [
          "购物",
          "餐饮"
        ],
        "openHours": "10:00-22:00",
        "address": "石景山区阜石路 100 号",
        "lat": 39.915,
        "lng": 116.215,
        "reason": [
          "室内不受天气影响",
          "业态丰富"
        ]
      },
      {
        "id": "m016",
        "name": "星巴克",
        "category": "咖啡",
        "scene": "喝什么",
        "distance": 600,
        "avgPrice": 38,
        "rating": 4.6,
        "status": "营业中",
        "image": "",
        "tags": [
          "咖啡",
          "社交"
        ],
        "openHours": "07:00-22:00",
        "address": "石景山区古城南路 1 号",
        "lat": 39.905,
        "lng": 116.223,
        "reason": [
          "适合下午茶",
          "步行 8 分钟"
        ]
      },
      {
        "id": "m017",
        "name": "蜜雪冰城",
        "category": "茶饮",
        "scene": "喝什么",
        "distance": 380,
        "avgPrice": 8,
        "rating": 4.2,
        "status": "营业中",
        "image": "",
        "tags": [
          "茶饮",
          "低价"
        ],
        "openHours": "09:00-22:00",
        "address": "石景山区八角路 6 号",
        "lat": 39.904,
        "lng": 116.226,
        "reason": [
          "价格最低",
          "最近可达"
        ]
      },
      {
        "id": "m018",
        "name": "喜茶",
        "category": "茶饮",
        "scene": "喝什么",
        "distance": 1200,
        "avgPrice": 30,
        "rating": 4.5,
        "status": "营业中",
        "image": "",
        "tags": [
          "茶饮",
          "新品"
        ],
        "openHours": "10:00-22:00",
        "address": "石景山区杨庄路 30 号",
        "lat": 39.9,
        "lng": 116.216,
        "reason": [
          "口碑好",
          "有当季新品"
        ]
      },
      {
        "id": "m019",
        "name": "轰趴馆·欢聚",
        "category": "轰趴",
        "scene": "聚会游",
        "distance": 2800,
        "avgPrice": 100,
        "rating": 4.6,
        "status": "营业中",
        "image": "",
        "tags": [
          "聚会",
          "包场"
        ],
        "openHours": "10:00-24:00",
        "address": "石景山区鲁谷路 55 号",
        "lat": 39.91,
        "lng": 116.23,
        "reason": [
          "适合多人聚会",
          "可包场"
        ]
      },
      {
        "id": "m020",
        "name": "桌游吧",
        "category": "桌游",
        "scene": "聚会游",
        "distance": 1600,
        "avgPrice": 45,
        "rating": 4.3,
        "status": "营业中",
        "image": "",
        "tags": [
          "桌游",
          "社交"
        ],
        "openHours": "12:00-23:00",
        "address": "石景山区八角南路 8 号",
        "lat": 39.906,
        "lng": 116.229,
        "reason": [
          "适合朋友小聚",
          "室内不受天气影响"
        ]
      }
    ]
  }
};

const quotes = {
  "code": 0,
  "data": {
    "m001": {
      "merchantId": "m001",
      "quotes": [
        {
          "id": "q-m001-dp",
          "merchantId": "m001",
          "channel": "dianping",
          "channelName": "大众点评",
          "productName": "双人碳火烧烤套餐",
          "price": 168,
          "originalPrice": 228,
          "perPerson": false,
          "couponFaceValue": 20,
          "couponId": "c-dp-20",
          "afterCouponPrice": 148,
          "url": "https://example.com/dianping/m001",
          "updatedAt": "2026-12-09T21:50:00+08:00",
          "source": "openapi",
          "needsCheck": false
        },
        {
          "id": "q-m001-mt",
          "merchantId": "m001",
          "channel": "meituan",
          "channelName": "美团",
          "productName": "3-4 人欢聚套餐",
          "price": 158,
          "originalPrice": 198,
          "perPerson": false,
          "couponFaceValue": 25,
          "couponId": "c-mt-25",
          "afterCouponPrice": 133,
          "url": "https://example.com/meituan/m001",
          "updatedAt": "2026-12-09T21:55:00+08:00",
          "source": "openapi",
          "needsCheck": false
        },
        {
          "id": "q-m001-tb",
          "merchantId": "m001",
          "channel": "taobao",
          "channelName": "淘宝",
          "productName": "100 元代金券",
          "price": 92,
          "originalPrice": 100,
          "perPerson": true,
          "couponFaceValue": 0,
          "couponId": null,
          "afterCouponPrice": 92,
          "url": "https://example.com/taobao/m001",
          "updatedAt": "2026-12-09T21:40:00+08:00",
          "source": "merchant_report",
          "needsCheck": false
        },
        {
          "id": "q-m001-dy",
          "merchantId": "m001",
          "channel": "douyin",
          "channelName": "抖音",
          "productName": "双人套餐直播价",
          "price": 139,
          "originalPrice": 198,
          "perPerson": false,
          "couponFaceValue": 15,
          "couponId": "c-dy-15",
          "afterCouponPrice": 124,
          "url": "https://example.com/douyin/m001",
          "updatedAt": "2026-12-09T21:58:00+08:00",
          "source": "openapi",
          "needsCheck": false
        },
        null
      ],
      "bestQuoteChannel": "douyin",
      "bestPrice": 124,
      "marketAvgPrice": 139.25,
      "maxSaving": 44,
      "savingRate": "26.2%",
      "stale": false
    },
    "m003": {
      "merchantId": "m003",
      "quotes": [
        {
          "id": "q-m003-dp",
          "merchantId": "m003",
          "channel": "dianping",
          "channelName": "大众点评",
          "productName": "4 人聚会套餐",
          "price": 388,
          "originalPrice": 488,
          "perPerson": false,
          "couponFaceValue": 40,
          "couponId": "c-dp-40",
          "afterCouponPrice": 348,
          "url": "https://example.com/dianping/m003",
          "updatedAt": "2026-12-09T22:00:00+08:00",
          "source": "openapi",
          "needsCheck": false
        },
        {
          "id": "q-m003-mt",
          "merchantId": "m003",
          "channel": "meituan",
          "channelName": "美团",
          "productName": "4 人餐",
          "price": 368,
          "originalPrice": 428,
          "perPerson": false,
          "couponFaceValue": 30,
          "couponId": "c-mt-30",
          "afterCouponPrice": 338,
          "url": "https://example.com/meituan/m003",
          "updatedAt": "2026-12-09T21:52:00+08:00",
          "source": "openapi",
          "needsCheck": false
        },
        null,
        {
          "id": "q-m003-dy",
          "merchantId": "m003",
          "channel": "douyin",
          "channelName": "抖音",
          "productName": "聚会套餐秒杀",
          "price": 328,
          "originalPrice": 428,
          "perPerson": false,
          "couponFaceValue": 10,
          "couponId": "c-dy-10",
          "afterCouponPrice": 318,
          "url": "https://example.com/douyin/m003",
          "updatedAt": "2026-12-09T21:45:00+08:00",
          "source": "public_page",
          "needsCheck": false
        },
        {
          "id": "q-m003-ks",
          "merchantId": "m003",
          "channel": "kuaishou",
          "channelName": "快手",
          "productName": "4 人餐团购",
          "price": 358,
          "originalPrice": 408,
          "perPerson": false,
          "couponFaceValue": 20,
          "couponId": "c-ks-20",
          "afterCouponPrice": 338,
          "url": "https://example.com/kuaishou/m003",
          "updatedAt": "2026-12-09T21:30:00+08:00",
          "source": "public_page",
          "needsCheck": false
        }
      ],
      "bestQuoteChannel": "douyin",
      "bestPrice": 318,
      "marketAvgPrice": 360.5,
      "maxSaving": 70,
      "savingRate": "18.0%",
      "stale": false
    },
    "m006": {
      "merchantId": "m006",
      "quotes": [
        {
          "id": "q-m006-dp",
          "merchantId": "m006",
          "channel": "dianping",
          "channelName": "大众点评",
          "productName": "单人刀削面套餐",
          "price": 25,
          "originalPrice": 30,
          "perPerson": true,
          "couponFaceValue": 5,
          "couponId": "c-dp-5",
          "afterCouponPrice": 20,
          "url": "https://example.com/dianping/m006",
          "updatedAt": "2026-12-09T21:20:00+08:00",
          "source": "openapi",
          "needsCheck": false
        },
        null,
        null,
        null,
        null
      ],
      "bestQuoteChannel": "dianping",
      "bestPrice": 20,
      "marketAvgPrice": 25,
      "maxSaving": 5,
      "savingRate": "20.0%",
      "stale": true
    }
  },
  "defaultMerchantId": "m001"
};

const coupons = {
  "code": 0,
  "data": {
    "available": [
      {
        "id": "c-dp-20",
        "merchantId": "m001",
        "channel": "dianping",
        "channelName": "大众点评",
        "title": "满 100 减 20",
        "faceValue": 20,
        "threshold": 100,
        "validFrom": "2026-12-01T00:00:00+08:00",
        "validTo": "2026-12-31T23:59:59+08:00",
        "code": "DP20261220XXXX",
        "status": "unclaimed",
        "claimTime": null,
        "source": "auto"
      },
      {
        "id": "c-mt-25",
        "merchantId": "m001",
        "channel": "meituan",
        "channelName": "美团",
        "title": "满 120 减 25",
        "faceValue": 25,
        "threshold": 120,
        "validFrom": "2026-12-01T00:00:00+08:00",
        "validTo": "2026-12-31T23:59:59+08:00",
        "code": "MT20261225XXXX",
        "status": "unclaimed",
        "claimTime": null,
        "source": "auto"
      },
      {
        "id": "c-dy-15",
        "merchantId": "m001",
        "channel": "douyin",
        "channelName": "抖音",
        "title": "无门槛 15 元券",
        "faceValue": 15,
        "threshold": 0,
        "validFrom": "2026-12-01T00:00:00+08:00",
        "validTo": "2026-12-31T23:59:59+08:00",
        "code": "DY20261215XXXX",
        "status": "unclaimed",
        "claimTime": null,
        "source": "auto"
      },
      {
        "id": "c-dp-40",
        "merchantId": "m003",
        "channel": "dianping",
        "channelName": "大众点评",
        "title": "满 300 减 40",
        "faceValue": 40,
        "threshold": 300,
        "validFrom": "2026-12-01T00:00:00+08:00",
        "validTo": "2026-12-31T23:59:59+08:00",
        "code": "DP20261240XXXX",
        "status": "unclaimed",
        "claimTime": null,
        "source": "auto"
      },
      {
        "id": "c-ks-20",
        "merchantId": "m003",
        "channel": "kuaishou",
        "channelName": "快手",
        "title": "满 200 减 20",
        "faceValue": 20,
        "threshold": 200,
        "validFrom": "2026-12-01T00:00:00+08:00",
        "validTo": "2026-12-31T23:59:59+08:00",
        "code": "KS20261220XXXX",
        "status": "unclaimed",
        "claimTime": null,
        "source": "auto"
      },
      {
        "id": "c-platform-10",
        "merchantId": null,
        "channel": "platform",
        "channelName": "平台券",
        "title": "平台通用 10 元券",
        "faceValue": 10,
        "threshold": 0,
        "validFrom": "2026-12-01T00:00:00+08:00",
        "validTo": "2026-12-31T23:59:59+08:00",
        "code": "PT20261010XXXX",
        "status": "unclaimed",
        "claimTime": null,
        "source": "auto"
      }
    ],
    "authorizedChannels": [
      "dianping",
      "meituan",
      "douyin"
    ],
    "unauthorizedChannels": [
      "taobao",
      "kuaishou"
    ]
  }
};

const weather = {
  "code": 0,
  "data": {
    "condition": "sunny",
    "temp": 22,
    "advice": {
      "text": "天气超舒服，正适合出门逛逛",
      "boostCategories": [
        "烧烤",
        "公园"
      ]
    }
  }
};

const recommend = {
  "code": 0,
  "data": {
    "categories": [
      "中餐",
      "面",
      "烧烤"
    ],
    "weights": [
      0.5,
      0.3,
      0.2
    ]
  }
};

const merchantSources = {
  "code": 0,
  "data": {
    "sources": [
      {
        "platform": "dianping",
        "platformMerchantId": "dp-8801",
        "source": "openapi",
        "name": "天印秘烤",
        "address": "石景山区八角路 12 号",
        "lat": 39.9042,
        "lng": 116.227,
        "phone": "138****8801",
        "licenseNo": "9111**********001",
        "capturedAt": "2026-12-09T10:00:00Z",
        "trustLevel": 1,
        "mergedInto": "m001"
      },
      {
        "platform": "meituan",
        "platformMerchantId": "mt-2201",
        "source": "merchant_report",
        "name": "天印秘烤(八角店)",
        "address": "北京市石景山区八角路12号",
        "lat": 39.9043,
        "lng": 116.2271,
        "phone": "138****8801",
        "licenseNo": "9111**********001",
        "capturedAt": "2026-12-09T10:05:00Z",
        "trustLevel": 2,
        "mergedInto": "m001"
      },
      {
        "platform": "douyin",
        "platformMerchantId": "dy-3301",
        "source": "public_page",
        "name": "天印秘烤",
        "address": "石景山区八角路 12 号",
        "lat": 39.9042,
        "lng": 116.227,
        "capturedAt": "2026-12-09T10:10:00Z",
        "trustLevel": 3,
        "mergedInto": "m001"
      },
      {
        "platform": "dianping",
        "platformMerchantId": "dp-8802",
        "source": "openapi",
        "name": "天泰快餐",
        "address": "石景山区古城南路 5 号",
        "lat": 39.906,
        "lng": 116.222,
        "capturedAt": "2026-12-09T10:00:00Z",
        "trustLevel": 1,
        "mergedInto": "m002"
      },
      {
        "platform": "meituan",
        "platformMerchantId": "mt-9902",
        "source": "openapi",
        "name": "同名天泰快餐(古城店)",
        "address": "朝阳区建国路 88 号",
        "lat": 39.908,
        "lng": 116.46,
        "capturedAt": "2026-12-09T10:00:00Z",
        "trustLevel": 1,
        "mergedInto": null
      },
      {
        "platform": "kuaishou",
        "platformMerchantId": "ks-4403",
        "source": "public_page",
        "name": "西山会友中餐厅",
        "address": "石景山区西山大街 88 号附 1",
        "lat": 39.9102,
        "lng": 116.2102,
        "capturedAt": "2026-12-09T10:12:00Z",
        "trustLevel": 3,
        "mergedInto": null
      },
      {
        "platform": "dianping",
        "platformMerchantId": "dp-8803",
        "source": "public_page",
        "name": "\u897f\u5c71\u4f1a\u53cb\u4e2d\u9910\u5385",
        "address": "\u77f3\u666f\u5c71\u533a\u897f\u5c71\u5927\u8857 88 \u53f7\u9644 1",
        "lat": 39.9101,
        "lng": 116.2103,
        "capturedAt": "2026-12-09T10:12:30Z",
        "trustLevel": 3,
        "mergedInto": null
      }
    ],
    "candidates": [
      {
        "pairId": "cand-001",
        "a": "dp-8801",
        "b": "mt-2201",
        "confidence": 0.96,
        "signals": {
          "nameSim": 0.94,
          "addressSim": 0.97,
          "distanceM": 12,
          "categoryMatch": true,
          "strongIdMatch": true
        },
        "state": "pending"
      },
      {
        "pairId": "cand-002",
        "a": "dp-8802",
        "b": "mt-9902",
        "confidence": 0.42,
        "signals": {
          "nameSim": 0.88,
          "addressSim": 0.2,
          "distanceM": 21000,
          "categoryMatch": true,
          "strongIdMatch": false
        },
        "state": "pending"
      },
      {
        "pairId": "cand-003",
        "a": "dp-8803",
        "b": "ks-4403",
        "confidence": 0.78,
        "signals": {
          "nameSim": 0.92,
          "addressSim": 0.7,
          "distanceM": 180,
          "categoryMatch": true,
          "strongIdMatch": false
        },
        "state": "pending"
      }
    ]
  }
};

module.exports = {
  merchants,
  quotes,
  coupons,
  weather,
  recommend,
  merchantSources,
};
