import { Dialog } from './Dialog'

const KEYS: [string, string[]][] = [
  ['เล่น / หยุด', ['Space']],
  ['ถอย / เดินหน้า 10 วิ', ['←', '→']],
  ['ช้าลง / เร็วขึ้น ทีละขั้น', ['S', 'D']],
  ['เสียง เบา / ดัง', ['↓', '↑']],
  ['ตอนถัดไป', ['N']],
  ['ปิดเสียง', ['M']],
  ['ตอนก่อนหน้า', ['P']],
  ['ช้าลง / เร็วขึ้น 0.25×', ['[', ']']],
  ['เต็มจอ', ['F']],
  ['ตั้งจุด OP จบ / ED เริ่ม', ['O', 'E']],
  ['หน้าต่างเล็กลอยบนสุด', ['I']],
  ['เปิด/ปิดรายการตอน', ['L']],
  ['โหมดโรงหนัง', ['T']],
  ['กลับต้นตอน', ['B']],
  ['ค้นหาเรื่อง', ['Ctrl', 'K']],
  ['ย้อนกลับ', ['Alt', '←']],
  ['คีย์ลัดทั้งหมด', ['?']]
]

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="คีย์ลัด" onClose={onClose} width={620} labelledBy="keys-title">
      <div className="keys">
        {KEYS.map(([label, ks]) => (
          <div key={label}>
            <span>{label}</span>
            <span>{ks.map((k) => <span className="kbd" key={k}>{k}</span>)}</span>
          </div>
        ))}
      </div>
    </Dialog>
  )
}
