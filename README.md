# dsh-usage-whale · DSH 余额小鲸鱼

住在 DeepSeek Harness（DSH）界面右下角的小鲸鱼。你的 DSH 接的是哪个站，它就显示哪个站的：

- **余额**和**今日已用**（气泡里，点鲸鱼刷新）
- **每轮花费**：每轮回复结束后飘一下这轮实际扣了多少（一轮里调了几次模型就把几笔加起来）
- **用量记录**：各模型花了多少（可切 今日 / 近 7 天 / 本月，整个账户 / 只看 DSH）、近 7 天每天花了多少、DSH 最近 20 笔
- 余额快用完时提醒，提醒里的「喂点米」直接打开那个站的充值页；菜单里也有「去充值」
- 菜单「收到边上」：整只缩到屏幕边只露一小截，点一下回来

数字都来自站点账单，不是本机按价格表估的。适用于提供「应用接入」接口的 new-api 系站点（智枢、灵枢等）。

## 安装

- **用过网站「客户端下载 → DeepSeek」一键配置的**：命令行版会自动装好；桌面版按配置工具的提示，在 DSH「插件」页点「添加插件」，粘贴：

  ```
  github:zhishuhub/dsh-usage-whale
  ```

- **命令行版手动装**：

  ```
  dsh plugin --profile web add github:zhishuhub/dsh-usage-whale
  ```

装好后重启 DSH。

## 它怎么知道接的是哪个站

不用填任何东西。插件读 DSH 的配置（`~/.dsh/cordis.patch.yml` 和各配置自己的 `cordis.patch.yml`），找出所有自定义服务商，用**各自的**密钥去问各自地址的 `/api/apps/connect/balance`：回得上的就是要显示的站。

- 密钥只发给它本来就属于的那个地址，不会把 A 家的密钥发给 B 家。
- 站点名字和图标取自站点公开的 `/api/status`。
- 密钥在网站上被删除或停用时，气泡会提示回网站重新跑一次一键配置。
- 一个站都没认出来时，退回原版的 DeepSeek 官方余额。

## 用到的站点接口

都用 DSH 里那个服务商自己的 `sk-` 密钥：

| 接口 | 用途 |
|---|---|
| `POST /api/apps/connect/balance` | 余额、是否快用完 |
| `POST /api/apps/connect/spend` | 今日、本月花费 |
| `POST /api/apps/connect/usage` | 各模型花费、近 7 天、最近 20 笔 |
| `POST /api/apps/connect/usage/recent` | 某一刻之后的每一笔（算每轮花费） |
| `GET /api/status` | 站点名字和图标 |

## 开发

```
node --test            # 需要能解析到 yaml 包；本地可用 YAML_ANCHOR=<装了 yaml 的 package.json> 指过去
node tools/ci-audit.mjs --no-pack
```

`lib/site.mjs` 是找站点、调接口的部分；`lib/index.js` 里「接的站」一节把余额、每轮花费、用量记录换成站点数据；前端 `assets/whale-widget.js` 基本沿用原版。

## 来源

基于 [MeteorNOX/DeepSeek-Balance-Whale-Widget](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget) v0.4.3 改造（MIT），鲸鱼形象、动画、气泡编辑器、音效等都来自原作。详见 `PROVENANCE.md`。
