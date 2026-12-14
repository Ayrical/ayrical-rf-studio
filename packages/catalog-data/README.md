# @ayrical-rf/catalog-data

`SYNTHETIC_BUNDLE` contains fictional equipment from Example Radio. The model names,
part numbers, radio performance, and regulatory entries exist for demos and tests.
Use verified equipment and regulatory records for engineering or purchasing decisions.

Pass `createSyntheticBomLookup()` to `resolveBom` from `@ayrical-rf/catalog-core`.
All parts are drafts, so each resolved part also produces an unpublished-item warning.

| Model | Configuration | Parts per end | Parts per link | Unsourced requirement |
| --- | --- | --- | --- | --- |
| Demo 5 | 1+0 integrated | EX-5-I, EX-POWER | None | None |
| Demo 5 | 1+0 external | EX-5-E, EX-5-DISH, EX-POWER | None | Antenna cable |
| Demo 11 | 2+0 XPIC external, 10.7 to 11.7 GHz | Two EX-11-E, one EX-11-DISH | EX-XPIC | Alignment kit |

To compare both products, select a 40 MHz channel in the US example region.
Demo 11 ranks first at 200 Mbps. Demo 5 ranks second at 100 Mbps.
