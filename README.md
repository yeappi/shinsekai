# SHINSEKAI / STACK TOGETHER

合言葉でつながる2〜8人のリアルタイム協力積み上げゲーム。ログイン不要。Node.js + ws + Matter.js。サーバーが60Hzの物理演算と約20Hzの状態配信を担当。

## Docker Compose
```sh
docker compose up -d --build
docker compose ps
curl -fsS http://127.0.0.1:8787/health
```
ポート8787はループバック限定。公開前に sudo tailscale serve status / sudo tailscale funnel status を確認し、既存サービスと干渉しない未使用のHTTPSポート（443/8443/10000）だけを選択する。管理画面は公開しない。公開URLには誰でもアクセス可能なので推測されにくい合言葉を使う。既存の公開設定を一括resetしない。

## ローカル開発
Node.js 22以上で npm install → npm start。http://localhost:3000 を2タブ開いて同じ合言葉で作成・参加。npm test で2クライアントの同期・落下・再開をテスト。

## 仕様
- ホストが開始。2〜8人、途中入室なし。
- 三角形・四角形・五角形・六角形を均等ランダム配布。ドラッグ・ボタン・キーボードで移動・回転・落下。
- 全員同時操作。安定したブロックを得点とし、落下で終了。最大220個。
- 切断復帰・永続記録・本番負荷試験は未実装。最大50室、400接続、入力頻度制限あり。
- Vercel・Supabaseは現段階では不要。
