// 架空データ（段階0の試作・テスト用）。実在の顧問先・明細・証憑ではない。
// 事業所 TEST-001「架空商事」のクレカ明細20件と領収書19枚、科目ルール。
// 各行のコメントは、テストで確かめたい場面。

function kichoSampleData() {
  var O = 'TEST-001', A = '架空カード';
  var statements = [
    { office: O, account: A, id: 'C-01', date: '2026-10-01', amount: 3520, memo: 'AMAZON.CO.JP' },          // 正常
    { office: O, account: A, id: 'C-02', date: '2026-10-02', amount: 1280, memo: 'ｽﾀｰﾊﾞｯｸｽ ｼﾌﾞﾔ' },        // 正常（半角カナ）
    { office: O, account: A, id: 'C-03', date: '2026-10-03', amount: 15400, memo: 'JR東日本 モバイルSUICA' }, // 正常
    { office: O, account: A, id: 'C-04', date: '2026-10-05', amount: 8800, memo: 'ヨドバシカメラ' },        // 日付ずれ2日・科目ルールが2つ
    { office: O, account: A, id: 'C-05', date: '2026-10-06', amount: 1100, memo: 'ドトールコーヒー' },      // 証憑競合（C-06と1枚を取り合う）
    { office: O, account: A, id: 'C-06', date: '2026-10-06', amount: 1100, memo: 'ドトールコーヒー' },      // 証憑競合
    { office: O, account: A, id: 'C-07', date: '2026-10-08', amount: 2200, memo: 'セブン-イレブン' },        // 同額複数（証憑2枚）
    { office: O, account: A, id: 'C-08', date: '2026-10-10', amount: 5500, memo: 'タクシー 日本交通' },     // 日付ずれ6日 → 候補なし
    { office: O, account: A, id: 'C-09', date: '2026-10-11', amount: 33000, memo: 'ADOBE *CREATIVE CLD' }, // 証憑なし
    { office: O, account: A, id: 'C-10', date: '2026-10-12', amount: 4400, memo: '東京ガス' },              // 金額・日付だけ一致（店名違い）
    { office: O, account: A, id: 'C-11', date: '2026-10-14', amount: -3520, memo: 'AMAZON.CO.JP 返品' },    // 返金 → 対象外
    { office: O, account: A, id: 'C-12', date: '2026-10-15', amount: 12100, memo: 'ｱｽｸﾙ' },                 // 正常
    { office: O, account: A, id: 'C-13', date: '2026-10-16', amount: 990, memo: 'ローソン' },               // 日付ずれ3日（境界）・科目ルールなし
    { office: O, account: A, id: 'C-14', date: '2026-10-18', amount: 6600, memo: 'さくらインターネット' },  // 正常（株式会社の有無）
    { office: O, account: A, id: 'C-15', date: '2026-10-20', amount: 7700, memo: '居酒屋 はなまる' },       // 照合は正常・科目ルールなし
    { office: O, account: A, id: 'C-16', date: '2026-10-21', amount: 2640, memo: 'ENEOS' },                 // 正常
    { office: O, account: A, id: 'C-17', date: '2026-10-22', amount: 1650, memo: 'タイムズ' },              // 正常
    { office: O, account: A, id: 'C-18', date: '2026-10-25', amount: 11000, memo: 'ヤマト運輸' },           // 正常（別事業所のルールは使わない）
    { office: O, account: A, id: 'C-19', date: '2026-10-27', amount: 3300, memo: '紀伊國屋書店' },          // 正常
    { office: O, account: A, id: 'C-20', date: '2026-10-29', amount: 19800, memo: 'AMAZON.CO.JP' }          // 正常
  ];
  var receipts = [
    { office: O, id: 'R-01', date: '2026-10-01', amount: 3520, store: 'Amazon.co.jp' },
    { office: O, id: 'R-02', date: '2026-10-02', amount: 1280, store: 'スターバックス 渋谷店' },
    { office: O, id: 'R-03', date: '2026-10-03', amount: 15400, store: 'JR東日本' },
    { office: O, id: 'R-04', date: '2026-10-03', amount: 8800, store: 'ヨドバシカメラ 新宿西口本店' },
    { office: O, id: 'R-05', date: '2026-10-06', amount: 1100, store: 'ドトールコーヒーショップ' },
    { office: O, id: 'R-06', date: '2026-10-08', amount: 2200, store: 'セブンイレブン 千代田店' },
    { office: O, id: 'R-07', date: '2026-10-09', amount: 2200, store: 'セブン-イレブン 神田店' },
    { office: O, id: 'R-08', date: '2026-10-16', amount: 5500, store: '日本交通' },
    { office: O, id: 'R-09', date: '2026-10-12', amount: 4400, store: '文具のまるやま' },
    { office: O, id: 'R-10', date: '2026-10-15', amount: 12100, store: 'アスクル' },
    { office: O, id: 'R-11', date: '2026-10-19', amount: 990, store: 'ローソン 神田駅前店' },
    { office: O, id: 'R-12', date: '2026-10-18', amount: 6600, store: 'さくらインターネット株式会社' },
    { office: O, id: 'R-13', date: '2026-10-20', amount: 7700, store: 'はなまる' },
    { office: O, id: 'R-14', date: '2026-10-21', amount: 2640, store: 'ENEOS 神田SS' },
    { office: O, id: 'R-15', date: '2026-10-22', amount: 1650, store: 'タイムズ駐車場' },
    { office: O, id: 'R-16', date: '2026-10-25', amount: 11000, store: 'ヤマト運輸' },
    { office: O, id: 'R-17', date: '2026-10-27', amount: 3300, store: '紀伊國屋書店 新宿本店' },
    { office: O, id: 'R-18', date: '2026-10-29', amount: 19800, store: 'Amazon.co.jp' },
    { office: O, id: 'R-19', date: '2026-10-30', amount: 550, store: '郵便局' }                       // 明細なし
  ];
  var u = '2026-11-27';
  var rules = [
    { office: O, pattern: 'AMAZON', account: '消耗品費', enabled: '適用', updated: u },
    { office: O, pattern: 'AMAZON', account: '工具器具備品', enabled: '無効', updated: u },  // 無効は使わない
    { office: O, pattern: 'スターバックス', account: '会議費', enabled: '適用', updated: u },
    { office: O, pattern: 'ドトール', account: '会議費', enabled: '適用', updated: u },
    { office: O, pattern: 'JR東日本', account: '旅費交通費', enabled: '適用', updated: u },
    { office: O, pattern: 'ヨドバシ', account: '消耗品費', enabled: '適用', updated: u },
    { office: O, pattern: 'ヨドバシ', account: '工具器具備品', enabled: '適用', updated: u }, // 同じ店で用途が違う
    { office: O, pattern: '日本交通', account: '旅費交通費', enabled: '適用', updated: u },
    { office: O, pattern: 'ADOBE', account: '通信費', enabled: '適用', updated: u },
    { office: O, pattern: '東京ガス', account: '水道光熱費', enabled: '適用', updated: u },
    { office: O, pattern: 'アスクル', account: '消耗品費', enabled: '適用', updated: u },
    { office: O, pattern: 'さくらインターネット', account: '通信費', enabled: '適用', updated: u },
    { office: O, pattern: 'ENEOS', account: '車両費', enabled: '適用', updated: u },
    { office: O, pattern: 'タイムズ', account: '旅費交通費', enabled: '適用', updated: u },
    { office: O, pattern: 'ヤマト運輸', account: '荷造運賃', enabled: '適用', updated: u },
    { office: O, pattern: '紀伊國屋', account: '新聞図書費', enabled: '適用', updated: u },
    { office: 'TEST-002', pattern: 'ヤマト運輸', account: '外注費', enabled: '適用', updated: u } // 別の事業所
  ];
  return { statements: statements, receipts: receipts, rules: rules };
}

if (typeof module !== 'undefined') module.exports = { kichoSampleData: kichoSampleData };
