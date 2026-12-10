# SHINSEKAI / STACK TOGETHER

2〜8人で合言葉を使って入室するリアルタイム協力積み上げゲーム。三角形・四角形・五角形・六角形を同じ足場に積む。サーバーが物理演算と勝敗を管理する。ログイン・DB不要。

## 起動
Node.js 22以上: npm install → npm start → http://localhost:3000
Docker: docker compose up -d --build
動作確認: curl -fsS http://127.0.0.1:8787/health

## 外部公開
Dockerは127.0.0.1:8787にのみ公開。既存のTailscale Serve/Funnelとポートの使用状況を確認し、未使用のHTTPSポートだけをゲーム専用に割り当てる。既存設定を上書き・一括resetしないこと。公開URLには誰でもアクセスできるため、推測されにくい合言葉を使う。

## 開発
npm test で2クライアントの同期テスト。戦績はメモリ上のみ。切断時の復帰、永続記録、本番負荷試験は未実装。Vercel・Supabaseは現段階では不要。
