# Compressed research corpora (2026-12-25)

The eight corpora the 2026-09-16 regrade reads, and their rejection logs, are stored
compressed. So are the 2026-09-02 `capture-all` corpus and its rejection log, and the
rejection logs of the two released `gated` corpora. The owner approved deleting the
uncompressed files to free disk: 109.47 GB became 3.30 GB. The two 2026-09-24 corpora are
still plain `.jsonl`.

They sit where the originals did, with `.zst` added, on the owner's laptop only. They are
gitignored and are not in R2. Each was restored and matched to its original by sha256
twice, the second time immediately before the original was deleted.

## Restore

No script reads `.zst`. Unpack a corpus before using it:

```bash
zstd -d --long=27 docs/research/r4/stop-cap.jsonl.zst
shasum -a 256 docs/research/r4/stop-cap.jsonl
```

`zstd -d` keeps the `.zst`. Compare the hash with the table, and delete the unpacked file
when the run is done. Do not unpack while `npm test` runs: `confirmFoldSealed` fails on any
write under `docs/`. The confirm-fold rows are sealed in this form too, so never page
through the output of `zstd -dc`.

## Register

Paths are under `docs/research/`.

| File | Bytes | Compressed | sha256 of the uncompressed file |
| --- | ---: | ---: | --- |
| `r3/capture-all-classfolds-2026-09-14.jsonl` | 17,584,744,472 | 436,074,945 | `80ed741c0759cc436f2aa19b5e8d57975f65eb19a2ed04c489fbebb836670fbd` |
| `r3/capture-all-classfolds-2026-09-14.jsonl.rejections.jsonl` | 414,103,070 | 11,288,129 | `5c4270e78e0c36f1a9a562a1ad3295379b2b8afa44c941026e6f84053c353a3f` |
| `r3/capture-all-classfolds.jsonl` | 16,709,806,104 | 400,591,071 | `23ee6b98504c3a9c1428aea5434a431fe15ef3e368dbed37fcdaf09c52c3712f` |
| `r3/capture-all-classfolds.jsonl.rejections.jsonl` | 414,103,070 | 11,288,129 | `5c4270e78e0c36f1a9a562a1ad3295379b2b8afa44c941026e6f84053c353a3f` |
| `r3/capture-all.jsonl` | 16,775,716,348 | 401,688,595 | `5ab22837cb163cee19132d1777f9eb4c6d94effc1963209dae9cc3feb97fa332` |
| `r3/capture-all.jsonl.rejections.jsonl` | 412,318,160 | 11,209,194 | `02799a90aa8b5ef2380a425b64e2fc3d51828bd913b4e2470f67bfdbe92cf87e` |
| `r3/gated-classfolds.jsonl.rejections.jsonl` | 643,634,372 | 17,293,405 | `7d0cc2a0b19ea0b10eefee10d1dc49b0b15d408485439dfe27929423189c455b` |
| `r3/gated.jsonl.rejections.jsonl` | 643,834,036 | 17,250,684 | `d462cf65b6f4b0f569850dfc34939d982bb69fc88d5e10ab4a9bd1f80d03e0b3` |
| `r4/class-default-gate-off.jsonl` | 7,202,590,811 | 338,132,104 | `1e005d551517b8d8527531d17b2014ce0a179f049c4605e59b797bfe5ac844c3` |
| `r4/class-default-gate-off.jsonl.rejections.jsonl` | 169,178,249 | 4,783,019 | `3b1c45da7210bb927d282a1546e19ccbf2f07046938b3428039bc404d545bc99` |
| `r4/class-default.jsonl` | 7,160,255,193 | 338,064,191 | `ec7493ca9c64b3c8c5210f062625362cdd15cc6fcb672484aa84023c340bafe9` |
| `r4/class-default.jsonl.rejections.jsonl` | 153,952,929 | 4,734,258 | `80869656abef6a737b1be060e70db6d3d1a269dd1de60168a6f9745359081dba` |
| `r4/review-window-96.jsonl` | 4,781,357,464 | 215,785,022 | `4ac425e4b1359a4f44d49c6536dab574328fdf52443aec0f61b92ccab6e6813a` |
| `r4/review-window-96.jsonl.rejections.jsonl` | 88,269,999 | 3,061,855 | `9a4e59d6762aba2d688b7994eb503c56a1a24b9cd5829f7acb63cb4fe08fa710` |
| `r4/review-window.jsonl` | 11,722,833,520 | 269,668,184 | `69b648ec0d87b0071f7688c83b29376e8210e5823d760fa39ff63928374babab` |
| `r4/review-window.jsonl.rejections.jsonl` | 241,255,674 | 8,212,755 | `e184d2118084fd0e82fa6fc92e7bccfe881bb59cc3cf8ed33967796976f0194d` |
| `r4/stop-cap-8.jsonl` | 7,004,323,375 | 272,314,521 | `e47a0646b374009d5dcd503a91c49484461c746ffccfef8e425093acc72f9b45` |
| `r4/stop-cap-8.jsonl.rejections.jsonl` | 175,458,071 | 4,898,916 | `3bf4dd9ff5e463a19331df47ae2d1f958e291a9aac28b1f56b89130643669d07` |
| `r4/stop-cap.jsonl` | 16,762,237,772 | 520,001,767 | `eabe996ea7ac3089513047b0aeefbf9d6e896cfc98d1c9c832c55753a79f4a1e` |
| `r4/stop-cap.jsonl.rejections.jsonl` | 408,647,360 | 11,534,989 | `68ee6ed6d6b5ea85c99dcb40d4db0d58afc8c9994252df4d56717bf228e7e24a` |
