# COROS 运动轨迹无损坐标转换器（FIT / GPX）

纯前端、零后端、可直接挂载到 **GitHub Pages** 并支持 iOS **PWA 离线添加到主屏幕** 的极简运动轨迹坐标转换工具。

## 核心特性

* **100% 无损二进制原位修改（`.fit`）**：绝不解包重编码，直接在原文件 `ArrayBuffer` 拷贝上定点覆写 `sint32` 经纬度并按 Garmin 官方查表算法重算尾部 `CRC-16`，完整保留心率、步频、功率、海拔、分段与高驰开发者字段，转换前后文件字节数完全一致。
* **GPX 无损属性替换（`.gpx`）**：使用原生 `DOMParser` + `XMLSerializer` 仅修改经纬度属性，保留 XML 声明头、`<time>` 时间戳及 `<gpxdata:*>` 扩展字段。
* **内置 Apple 健身首段纠偏（Skip 48）**：默认开启，规避 iOS 18+ Apple 健身 App 在中国大陆地区对第三方导入路线前 48 个采样点自动二次加偏的已知 Bug（`FB25306175`），实测可使起终点与跑道首尾无缝贴合。也支持一键切换为「全量转换（0）」或 `GCJ-02 → WGS-84`。
* **极简 iOS 工作流**：支持调用 iOS 原生分享面板（Web Share API）一步发送至 **HealthFit**；多文件混合导入时支持内置零依赖离线 `.zip` 一键打包下载。
* **零网络上传**：所有计算均在浏览器本地内存中完成，支持离线 PWA 运行。

## GitHub Pages 一键部署步骤

1. 在 GitHub 新建一个公开仓库（例如 `coros-coord-converter`）。
2. 将本项目根目录文件推送至仓库的 `main` 分支（`.gitignore` 已自动忽略本地 `test-samples/` 与 `test-output/` 测试轨迹，保护个人位置隐私）：
   ```bash
   git init
   git add .
   git commit -m "feat: initial COROS lossless FIT/GPX coordinate converter"
   git branch -M main
   git remote add origin https://github.com/<你的用户名>/coros-coord-converter.git
   git push -u origin main
   ```
3. 打开仓库 **Settings → Pages → Build and deployment**：
   * **Source**：选择 `Deploy from a branch`
   * **Branch**：选择 `main` / `/ (root)`，点击 **Save**。
4. 等待约 1 分钟后，在 iPhone Safari 中打开生成的 `https://<你的用户名>.github.io/coros-coord-converter/` 链接，点击底部 **分享 → 添加到主屏幕**，即可像原生 App 一样离线使用。
