import { PureComponent } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import './style.css';

type MarkdownNode = { type: string; children?: MarkdownNode[] };

function limitMarkdownNesting() {
  return (root: MarkdownNode) => {
    const remaining = [{ node: root, depth: 0 }];
    while (remaining.length) {
      const entry = remaining.pop();
      if (!entry) break;
      // 极深的引用和列表可能撑爆 WebView 渲染栈，由当前消息降级到原文。
      if (entry.depth > 64) throw new Error('Markdown 嵌套层级过深');
      for (const child of entry.node.children ?? []) {
        remaining.push({ node: child, depth: entry.depth + 1 });
      }
    }
  };
}

function webLink(value: string) {
  if (!/^https?:\/\//i.test(value)) return;
  try {
    const url = new URL(value);
    if (url.hostname && !url.username && !url.password) return url.href;
  } catch {
    return;
  }
}

const components: Components = {
  a({ href, title, children }) {
    return href ? <a href={href} title={title} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{children}</a> : <>{children}</>;
  },
  img({ alt }) {
    return alt || null;
  },
  pre({ children }) {
    return <pre tabIndex={0} aria-label="代码块">{children}</pre>;
  },
  table({ children }) {
    return <div className="ai-chat-markdown-table" role="region" aria-label="表格" tabIndex={0}>
      <table>{children}</table>
    </div>;
  },
};

export default class MessageMarkdown extends PureComponent<{ text: string; complete?: boolean }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    const { text, complete = true } = this.props;
    if (this.state.failed) return <div className="ai-chat-markdown ai-chat-markdown-fallback">{text}</div>;

    return <div className="ai-chat-markdown">
      <Markdown skipHtml remarkPlugins={[remarkGfm, limitMarkdownNesting, remarkBreaks]}
        urlTransform={(url, key) => complete && key === 'href' ? webLink(url) : undefined} components={components}>
        {text}
      </Markdown>
    </div>;
  }
}
