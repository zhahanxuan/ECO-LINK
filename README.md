# ECO-Link 智能骑行模块数据记录平台

这是一个基于 PPT 内容制作的静态数据记录网站，放在 `D:\Eco-link`。

## 打开方式

Web Bluetooth 需要安全上下文。建议在 `D:\Eco-link` 目录运行：

```powershell
python -m http.server 8080
```

然后用 Chrome 或 Edge 打开：

```text
http://localhost:8080
```

## 蓝牙数据格式

默认支持两种通知数据：

```json
{"speed":18.4,"lean":8,"vibration":0.12,"battery":91}
```

或：

```text
18.4,8,0.12,91
```

CSV 也可以继续追加经纬度：

```text
18.4,8,0.12,91,32.0603,118.7969
```

页面中可以修改 Service UUID、Characteristic UUID 和预警规则。
