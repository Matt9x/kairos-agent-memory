# 两组独立的静态语义重建

**只给新声明和题面时，28/32 项明确匹配，4/32 项被标为有歧义。** 单独提供不含局部名的公开术语解释后，另一位代理对 32 项均给出唯一且与封存合同一致的对应关系。两人均为软件代理，未动用真实用户或独立人类评分。这一差异同时涉及代理、顺序和说明条件，不能估计说明的因果收益。

## 限制和方法

- 题面与两份答案在本地对象 `5380bd0` 固定后，由 [blind.py](blind.py) 分别产生独立随机题序、票号和分离的对应表。每组仅得到其 32 份问题，隔离上下文，不得查看其他材料、旧例、新旧对照、任务类别或标准答案。先各自封卷，再关联。分歧与未知保留在原分母，不按答卷换题。
- 一个正式形参对应一个局部名。全量对应一致且答卷声明唯一才计入 matched，声明有多种可行解释始终计入 ambiguous。结果见[逐项记录及输入输出摘要](reconstruction.json)。再生时随机票号不同，需逐项比对而不能混用键文件。盲核说明不向正式客户端发送。
- 首轮的歧义集中在两题的两种意图。编号 81 的 [PyG 公共接口说明](https://pytorch-geometric.readthedocs.io/en/latest/generated/torch_geometric.nn.pool.nearest.html)以第二组点逐项查询第一组。本批按该说明封存。实测源码在[旧快照](https://github.com/pyg-team/pytorch_geometric/blob/d47d9cde477e1ab25821178968538eddeabc351a/torch_geometric/nn/pool/__init__.py)和[新快照](https://github.com/pyg-team/pytorch_geometric/blob/76ff9c2ce18c8cebf52122b57e2aeadce9793d10/torch_geometric/nn/pool/__init__.py)中均按 x、y 次序转交后端。另行核对的 [torch-cluster CPU 实现](https://github.com/rusty1s/pytorch_cluster/blob/master/torch_cluster/nearest.py)有按此顺序调用 [SciPy vq](https://docs.scipy.org/doc/scipy/reference/generated/scipy.cluster.vq.vq.html) 的路径，后者按第一个输入的各行查找第二个输入，存在方向解释差异。该后端链接不是本批依赖锁，未运行任何后端。不能把这道题的静态分数当作最近邻的实测返回行为。
- 编号 159 的图像对照中，x 和 y 的用途依赖[图像质量指标的约定](https://piq.readthedocs.io/en/latest/modules.html)。只给参数字母无法保证识别哪幅图是参考。未验证该指标的实际计算结果。
- 在首次本批运行前指定三个报告范围。主报告为全 16 个所有者。单独去除第 81 项后重算 15 个所有者，再去除 81、159 后重算 14 个完全明确的所有者。相同所有者的所有客户端、提示、种子、目标和臂一起去除，保持原来的 10,000 次整仓配对重抽。不因模型结果改变排除项，辅助面板不取代主判断。
