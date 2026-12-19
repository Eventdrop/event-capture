# EventDrop concurrent guest simulation

Run from the repository root with Node 22+ after npm ci.

```sh
node scripts/eventdrop-load.mjs
node scripts/eventdrop-load.mjs --stagger 50 200
node scripts/eventdrop-load.mjs --strict-codes 50
```

The default run starts groups of 20, 50, 100, 200 and 500 guests. Each group uses a fresh in-memory album. For every five guests, three send a photo, one sends a video and one only reads. Every guest reads the video gallery. The observer checks stored photo paths during activity. Stagger delays each new guest by 5 ms. Strict mode exits with code 1 when duplicate photo share codes are detected.

This runs the repository photo upload and insert logic, video grant creation, video initiation, finalization and gallery listing with pagination. It replaces database and storage operations with memory objects, uses metadata instead of actual media and never needs credentials. It does not test QR scanning, network transfers, Vercel, Postgres constraints, device compression, real slideshow rendering or production throughput. Timings are local only. Do not point tests at a preview connected to production.

Baseline on 4b97e65 with 50 simultaneous guests produced 30 photo records with 29 repeated codes and 10 ready videos. The count-based code can collide when concurrent readers see the same count. The mock records collisions rather than enforcing a database constraint. This does not imply any particular loss rate in production. After fixing share code allocation, repeat the strict test and verify old links on a separate staging database.
