# 旧调用仍能绑定，哪些结论还需要复核？

**建议把“显式实参绑定已核对”与“默认行为未变”“仍推荐使用”分别标注。** 在留出集投影可重用的 48 条调用中，4 条遇到同名省略参数的默认表达式变化。另有旧调用仍能绑定、形参摘要也未变，却新增弃用警告请求的真实例子。没有据此推断模型出错，也没有调整主试验的得分。

## 分母和信号

独立审查者在打开上游源码前固定了[口径](scope-protocol.md)。审查只使用任务清单、两份已固定的项目辅助脚本和散列匹配的公开文件，不读取模型回答。旧例按新声明绑定后须与当前参考调用的参数值位置一致。另算调用投影能否复用，未查询运行时记忆库。

| 题次 | 开发集 | 留出集 |
|---|---:|---:|
| 旧调用已失效 | 6 | 17 |
| 绑定保持，函数体发生变化 | 10 | 32 |
| 稳定符号对照 | 5 | 17 |
| 上述变化题中投影仍可重用 | 10/10 | 31/32 |
| 重用的变化题中，同名省略参数默认表达式有变化 | 0/10 | 4/31 |
| 扩大到省略参数新增、移除或默认变更 | 5/10 | 11/31 |
| 再计入装饰器或返回标注变化、新弃用线索 | 8/10 | 19/31 |

每个留出仓库贡献一条函数体变化且绑定保持的题目。排除一条投影未复用的调用后，31 条对应 31 个仓库。加上 17 个稳定对照得到 48 条可重用调用。全样本 22 个稳定对照都没有上述信号。表中后三行逐层扩大，并非互斥。19/31 只表示一种宽松的筛查策略会多提示多少题，不能称为运行时故障率。

## 为什么默认值变化不能直接判错

两版均未显式传入的同名参数中，共有 6 个默认表达式发生变化，分布在 4 道留出题。3 个是直接常量对直接常量。另 3 个包含表达式，仅比较语法树，不求值。这 4 例也都伴随其他签名形状变化，因此不能把额外信号的效用与一般签名变化完全分开。

| 题目 | 可核验的声明变化 | 解释边界 |
|---|---|---|
| xarray `DataArray.quantile` | [旧 interpolation 默认 linear](https://github.com/pydata/xarray/blob/cc53a77ff0c8aaf8686f0b0bd7f75985b74e2054/xarray/core/dataarray.py#L3251-L3256)，[新 interpolation 为 None，新增 method 默认 linear](https://github.com/pydata/xarray/blob/2aa2e73c71cf5241abe9802909153dd24da2be00/xarray/core/dataarray.py#L5233-L5242) | 新参数可能接手旧行为。不能据此断言分位数结果变化。 |
| Matplotlib `Axes.bxp` | [旧 vert 默认 True](https://github.com/matplotlib/matplotlib/blob/8fb842c78f1b57b13a3d0fe63e83f3d31694f887/lib/matplotlib/axes/_axes.py#L4058)，[新 vert 为 None，另有 orientation 默认 vertical](https://github.com/matplotlib/matplotlib/blob/69c7534c7b45119dd9d33d1c32a7ff4c48d8080f/lib/matplotlib/axes/_axes.py#L4641-L4648) | 声明有变，不能断言绘图方向改变。 |
| aiohttp `ClientSession.ws_connect` | [旧 ssl 为 None、timeout 为 10.0](https://github.com/aio-libs/aiohttp/blob/996de2629ef6b4c2934a7c04dfd49d0950d4c43b/aiohttp/client.py#L699-L716)，[新 ssl 为 True、timeout 为具名标记](https://github.com/aio-libs/aiohttp/blob/8aaaba3ec798327ab5ab52c977fb7395b56c54a4/aiohttp/client.py#L864-L885) | 只报告声明，不推断连接和超时行为。 |
| FastAPI `jsonable_encoder` | [旧 exclude 与 custom_encoder 为调用表达式和字典表达式](https://github.com/fastapi/fastapi/blob/56e43ba204e6a7f2f7468d55c8cc835e7b5616c7/fastapi/encoders.py#L30-L38)，[新版两项皆为 None](https://github.com/fastapi/fastapi/blob/ebdeda2de6e17036e3048940b7a9e725ef6a95b7/fastapi/encoders.py#L102-L178) | 内部初始化可能保留原有结果，未测试序列化行为。 |

## 告警的反例与负对照

以下三例为读完静态计数后选取的解释性核查。没有运行上游函数、装饰器、注解或默认表达式。

- Pydantic `BaseModel.copy` 在 [v1.10.15](https://github.com/pydantic/pydantic/blob/5476a758c8ac59887dbfa3aa1c3481d0a0e20837/pydantic/main.py#L627-L657) 与 [v2.11.3](https://github.com/pydantic/pydantic/blob/876bf76f34f9ab313923a3428a4d4aaf00144f43/pydantic/main.py#L1455-L1495) 的展示签名相同。新版有弃用装饰器，并在文档字符串后的第一条语句直接请求弃用告警。旧调用显式传递的 `update` 和 `deep` 仍可正确绑定。
- Plotly `scatter_mapbox` 从 [v4.14.3](https://github.com/plotly/plotly.py/blob/6c463ee500960000341cc735b2d95680ac48e3ad/packages/python/plotly/plotly/express/_chart_types.py#L1093-L1126) 到 [v6.2.0](https://github.com/plotly/plotly.py/blob/12be40788fcaba7e83d9315a7817dea4a4aace95/plotly/express/_chart_types.py#L1389-L1432) 也在第一条非文档语句增加弃用告警请求。告警是否显示仍受过滤规则影响。
- Starlette `FileResponse.__init__` 从 [0.27.0](https://github.com/Kludex/starlette/blob/0c4b68ac4e179a788e38bac28f299dcad0f36e99/starlette/responses.py#L286-L320) 到 [0.46.1](https://github.com/Kludex/starlette/blob/df754caeff0eb6dbdf749c43a8501395f6c0d455/starlette/responses.py#L292-L311) 虽新增弃用告警，但它位于 `method` 不是 None 时才进入的分支。本题没有传入 `method`，其声明默认值是 None。单靠搜索告警名称会多提示这道题。

## 复跑

在源码仓库根部运行以下命令，把 CACHE 替换为本地已核验缓存路径。只需 Python 标准库，本次使用 3.14.0。程序读取固定提交下的文本并核对 SHA-256，拒绝覆盖内容不同的结果文件。

```sh
python -I -B research/utility/test_scope_audit.py --cache CACHE
python -I -B research/utility/scope_audit.py --cache CACHE --output scope.json
```

六项单元测试包括接收者处理、常量类型、仅语法比较、文档与空白、显式覆盖和多重声明。三例告警另做位置与分支核验。两轮结果 SHA-256 均为 `404255a1feeccb834c7ad0cb708e6361efaf17c77e4f21f703ca78c180fe5226`。共享同一套声明、任务和 Python AST 解析会带来共同盲点。对库函数真实输出、调用副作用、模型主观判断和用户采纳，本检验均不作推断。
