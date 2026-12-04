# 小红书文案

## 标题备选

1. **读长文档不再复制粘贴｜Paseo 文档侧栏**
2. **把 README、规格、论文放进 AI 侧栏，选中一段直接问**
3. **给 Paseo 做了个文档侧栏，聊天和文档终于不用来回切了**

推荐第 1 个：痛点明确，关键词全。

## 正文

读 README、规格、论文的时候，最烦的一步是什么？

找到一段话 → 复制 → 切回聊天框 → 粘贴 → 再解释一遍我在看什么。

我给 Paseo 做了一个文档侧栏，把这个循环省掉了。

几个我常用的点：

- 会话里点文件链接，文档直接在右侧栏打开，聊天还在
- 文件树能搜，文档里也能查找
- Markdown / Word / HTML / PDF 都能读，表格、公式正常渲染
- 选中一段 → 引用提问 → 选模型/thinking → 回答直接出现在侧聊小窗
- 小窗可以收起成胶囊，切走隐藏，切回来还在

有个细节我特意做了对比：  
侧栏没开时，点文件链接走的是 Paseo 原生文件标签，聊天会被挤走；  
打开 Docs 侧栏后，同一个链接才会在侧栏打开。

安装：

`paseo plugin add syfu96/docs-sidebar`

GitHub 备用：`paseo plugin add git:SyFu96/paseo-docs-sidebar`

你平时读长文档会怎么问 agent？评论区聊聊。

## 话题标签

#Paseo #AI编程 #效率工具 #文档阅读 #Agent #程序员 #开源 #AI工具 #README

## 封面建议

- 3:4，1080×1440，用 `promo/xiaohongshu-cover.png`
- 封面大字：**读文档 不用复制粘贴**
- 副标题：Paseo 文档侧栏 · 选中一段直接问 agent
- 背景用引用小窗/模型选择截图，暗色 + 蓝色高光

## 发布建议

- 视频用 `promo/xiaohongshu-15s.mp4`，9:16，前 3 秒就是「侧栏没开 → 原生标签」的对比
- 正文不要放外链，安装命令放**置顶评论**；小红书对正文外链不友好
- 第一张图用封面，第二张用 `assets/screenshot-quote.png`，第三张用 `assets/screenshot-quote-model.png`
- 发布后 1 小时内回复评论，尤其是「和 Cursor/Claude 有什么区别」这类问题
- 不要写「PDF 里选中提问」；引用只支持 Markdown 预览和文本源码

## 置顶评论

> 安装命令：`paseo plugin add syfu96/docs-sidebar`  
> GitHub 备用：`paseo plugin add git:SyFu96/paseo-docs-sidebar`。  
> 想看哪部分细节可以告诉我，我再录一条。
