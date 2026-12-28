import { invoke } from '@tauri-apps/api/core'
import { useEffect, useState } from 'react'

export function IlveUpdate() {
  const [version, setVersion] = useState('')
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return
    const check = () => void invoke<string>('ilve_update').then(setVersion).catch(() => {})
    check()
    const timer = setInterval(check, 15000)
    return () => clearInterval(timer)
  }, [])
  if (!version) return null
  return <button style={{position:'fixed', zIndex:2147483646,right:20,top:56,border:0,background:'#e6daff',color:'#332451',borderRadius:16,padding:'12px 18px',cursor:'pointer',font:'600 14px system-ui'}} onClick={() => void invoke('ilve_show')}>Доступна новая версия {version} · Открыть Ilve Studio ↗</button>
}
