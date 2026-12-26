import { Check, ChevronRight, KeyRound, Radio, Server } from 'lucide-react';
import { t } from './i18n';
import type { Config } from './types';
import './setup.css';

const steps = [
  {kind:'providers', icon:Server, label:t('供应商','Provider'), detail:t('填入名称与 API 基础地址，例如 https://relay.example/v1。不要包含 /responses 等接口路径。','Name the service and enter a base URL such as https://relay.example/v1. Leave off /responses and other endpoint paths.')},
  {kind:'connections', icon:KeyRound, label:t('分组','Group'), detail:t('选择协议，填写此分组的 API 密钥和计费倍率。只支持流式的线路请打开流式探测。','Pick a protocol, provide the group API key and check its billing multiplier. Turn on streaming for streaming-only routes.')},
  {kind:'monitors', icon:Radio, label:t('监控','Monitor'), detail:t('填入模型 ID 和检测间隔。建议首次将次数上限设为 1，核对结果和用量后再放开。','Enter the model ID and interval. Start with a run limit of 1 and review the result and token usage before raising it.')},
] as const;

export function Setup({config,open}:{config:Config;open:(kind:typeof steps[number]['kind'])=>void}) {
  const index = steps.findIndex(step => config[step.kind].length === 0);
  if(index === -1) return null;
  const active = steps[index];
  return <section className="cw-setup">
    <div className="cw-setup-intro">
      <span>CandyWatch · V3 · {index+1} / {steps.length}</span>
      <h2>{t('开始首次检测','Set up your first check')}</h2>
      <p>{t('每个监控项每轮调用一次模型。启用定时检测或手动检测会产生 API 用量。','Each monitor sends one request per check. Scheduled and manual checks both use your API quota.')}</p>
    </div>
    <ol>{steps.map(({kind,icon:Icon,label,detail},i) => <li key={kind} aria-current={index===i?'step':undefined}>
      <span>{index>i?<Check size={17}/>:<Icon size={17}/>}</span>
      <div><strong>{i+1}. {label}</strong>{index===i?<p>{detail}</p>:index>i?<small>{t('已配置','Configured')}</small>:null}</div>
    </li>)}</ol>
    <button className="primary" data-tip={t(`新建第一个${active.label}`,`Create your first ${active.label.toLowerCase()}`)} onClick={()=>open(active.kind)}>{t(`添加${active.label}`,`Add ${active.label.toLowerCase()}`)}<ChevronRight size={16}/></button>
  </section>;
}
