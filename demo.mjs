import {createMathstride} from './mathstride.mjs'
const get=id=>document.getElementById(id)
const input=get('input'), preview=get('preview'), status=get('status')
const initial=input.value
let lib
function render(){
  preview.replaceChildren()
  try{
    const parts=input.value.split(',')
    if(parts.some(v=>!v.trim()||!Number.isFinite(Number(v))))throw Error('Enter finite numbers separated by commas.')
    const y=Float64Array.from(parts, Number)
    const stats=lib.summary(y)
    const line=y.length>1?lib.fit(Float64Array.from(y,(_,i)=>i),y):null
    status.textContent=y.length+' samples · population statistics'
    preview.textContent=Object.entries({...stats,...line}).map(([k,v])=>k+'   '+Number(v.toPrecision(10))).join('\n')
  }catch(error){status.textContent=error.message}
}
try {
  lib=await createMathstride()
  get('run').disabled=false
  get('run').onclick=()=>render(true)
  get('reset').onclick=()=>{input.value=initial;render()}
  let timer
  input.oninput=()=>{clearTimeout(timer);timer=setTimeout(()=>render(),240)}
  render()
}catch{status.textContent='The module could not load. Serve the web folder over HTTP and reload.'}
