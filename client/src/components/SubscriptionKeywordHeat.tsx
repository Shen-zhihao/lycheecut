import {keywordHeatFeeds, type KeywordHeatTime} from '../subscriptionHeat';
import {Badge, Toolbar} from './ui';
import './subscription-keyword-heat.css';

function SampleTimes({times}: {times: KeywordHeatTime[]}) {
  if (times.length === 0) return null;
  return <div className="subscription-keyword-heat-times">
    {times.map(time => <span key={time.label}>
      {time.label}　<time dateTime={time.value}>{new Date(time.value).toLocaleString('zh-CN', {
        timeZone: 'Asia/Shanghai',
        hour12: false,
      })}</time>（北京时间）
    </span>)}
  </div>;
}

export default function SubscriptionKeywordHeat({value}: {value: unknown}) {
  const feeds = keywordHeatFeeds(value);
  if (feeds.length === 0) return null;

  return <section className="subscription-keyword-heat" aria-label="关键词热度">
    <h3>关键词热度</h3>
    <p className="subscription-keyword-heat-note">各来源单独观测。同源同榜的可比样本提供变化，缺少变化数据时显示「不可比」。</p>
    {feeds.map(feed => <section className="subscription-keyword-heat-feed" key={feed.id} aria-label={feed.label}>
      <Toolbar className="subscription-keyword-heat-heading">
        <h4>{feed.label}</h4>
        <Badge label={feed.stateLabel} variant={feed.variant}/>
        {feed.observedCount !== null && <span className="subscription-keyword-heat-count">已观察 {feed.observedCount} 项</span>}
      </Toolbar>
      <p className="subscription-keyword-heat-description">{feed.description}</p>
      <SampleTimes times={feed.times}/>
      {feed.items.length > 0 && <ul className="subscription-keyword-heat-items">
        {feed.items.map((item, index) => <li key={`${item.word}:${index}`}>
          <strong className="subscription-keyword-heat-word">{item.word}</strong>
          <dl className="subscription-keyword-heat-metrics">
            {item.metrics.map(metric => <div key={metric.label}>
              <dt>{metric.label}</dt>
              <dd>{metric.value}</dd>
            </div>)}
          </dl>
          <SampleTimes times={item.times}/>
        </li>)}
      </ul>}
    </section>)}
  </section>;
}
