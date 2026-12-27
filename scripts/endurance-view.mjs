import fs from 'node:fs'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
const dir=process.argv[2]
if(!dir||!/^endurance051\.[a-z0-9]+$/i.test(path.basename(dir)))throw Error('指定本次测试的日志目录')
function read(f){return fs.existsSync(dir+'/'+f)?fs.readFileSync(dir+'/'+f,'utf8').trim():''}
function render(){
 const end=read('exit')!==''||!!read('interrupted')
 const info=execFileSync(process.execPath,['scripts/endurance-report.mjs',dir],{encoding:'utf8'}).trim().split(' ')
 const data=read('rss.csv').split('\n').slice(1).map(l=>l.split(',').map(Number)).filter(row=>row[1]>100&&row.length===3)
 const gap=Date.now()/1000-(data.at(-1)?.[0]||0)
 const status=end?info[0]:gap>360?'等待新采样':'持续负载中'
 const clock=v=>[Math.floor(v/3600),Math.floor(v/60)%60,Math.floor(v)%60].map(n=>String(n).padStart(2,'0')).join(':')
 const metric=(label,value)=>'<article><div>'+label+'</div><b>'+value+'</b></article>'
 function plot(col,scale,name,unit,color){
 const values=data.map(row=>row[col]/scale)
 if(!values.length)return ''
 const peak=Math.max(...values),cap=Math.max(1,peak*1.15)
 const pts=values.map((x,i)=>(i*940/Math.max(1,values.length-1)).toFixed(2)+','+(135-130*x/cap).toFixed(2)).join(' ')
 return '<section><div><strong>'+name+'</strong>　最近 '+values.at(-1).toFixed(1)+unit+'　峰值 '+peak.toFixed(1)+unit+'</div><svg viewBox="0 0 940 140" preserveAspectRatio="none"><path d="M0 45h940M0 90h940M0 135h940" stroke="#e9eff5"/><polygon points="0,135 '+pts+' 940,135" fill="'+color+'" opacity=".08"/><polyline points="'+pts+'" fill="none" stroke="'+color+'" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg><footer><span>开始</span><span>样本序号 · '+values.length+' 个采样点</span><span>最新</span></footer></section>'
 }
 const seconds=Number(info[1]),ratio=Math.min(100,100*seconds/86400)
 const html=`<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`+(end?'':'<meta http-equiv="refresh" content="65">')+`<title>TablePilot · 持续负载</title><style>
 *{box-sizing:border-box}body{background:#f3f6fb;font:14px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#62738b;margin:0;font-variant-numeric:tabular-nums}main{max-width:1040px;margin:5vh auto;padding:16px}h1,strong,b{color:#182f4f}h1{letter-spacing:-.04em}header,footer,nav{display:flex;align-items:center;justify-content:space-between;gap:10px}header{font-weight:650;color:#1261cb}i{height:6px;display:block;border-radius:8px;background:#dbe6f5;overflow:hidden;margin-bottom:24px}em{display:block;height:100%;background:#1481ff}section,article{padding:22px;border-radius:18px;background:#fff;border:1px solid #e2e8f1}article{flex:1}section{margin-top:14px}b{display:block;font-size:23px;margin-top:8px}svg{width:100%;height:140px;margin:14px 0 4px}footer{font-size:12px}a{color:#186ad8;text-decoration:none}p{line-height:1.7}@media(max-width:600px){nav{flex-wrap:wrap}b{font-size:18px}article{min-width:42%}h1{font-size:22px}}
 </style><main><header>TablePilot　/　个人版 0.5.1<span>`+status+' · '+ratio.toFixed(2)+'%</span></header><h1>千万行持续负载　·　24 小时</h1><i><em style="width:'+ratio+'%"></em></i><nav>'+metric('完整循环累计时长',clock(seconds))+metric('千万行编码轮次',Number(info[2]).toLocaleString('en-US'))+metric('进程采样峰值',(Math.max(0,...data.map(x=>x[1]))/1024).toFixed(2)+' MiB')+'</nav>'+plot(1,1024,'常驻内存',' MiB','#157df7')+plot(2,1,'进程 CPU','%','#159c86')+'<p>本机 SQLite 合成数据，每小时重建缓存并进行磁盘排序。交替编码 CSV 与 JSON，校验行数和各自的输出摘要。CPU 按单核 100% 计。采样每 10 秒一次，图表每 5 分钟更新。尚未到达 24 小时或没有正常退出记录时，测试结果待定。</p><footer><span>快照生成于 '+new Date().toLocaleString('zh-CN')+'</span><a href="report.md">详细记录</a><a href="rss.csv">进程采样</a><a href="test.log">逐轮日志</a></footer></main></html>'
 fs.writeFileSync(dir+'/index.tmp',html);fs.renameSync(dir+'/index.tmp',dir+'/index.html')
 if(!end&&process.argv.includes('--watch')&&gap<900)setTimeout(render,60000)
}
render()
