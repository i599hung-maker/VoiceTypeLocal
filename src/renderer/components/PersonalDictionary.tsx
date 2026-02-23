import { useState } from 'react'
import { useDictionary } from '../hooks/useIPC'

export default function PersonalDictionary() {
  const { entries, add, remove } = useDictionary()
  const [newTerm, setNewTerm] = useState('')
  const [newPronunciation, setNewPronunciation] = useState('')
  const [newNote, setNewNote] = useState('')
  const [search, setSearch] = useState('')
  const [currentPage, setCurrentPage] = useState(0)
  const pageSize = 5

  const handleAdd = async () => {
    if (!newTerm.trim()) return
    await add(newTerm.trim(), newPronunciation.trim(), newNote.trim())
    setNewTerm('')
    setNewPronunciation('')
    setNewNote('')
  }

  const filtered = search
    ? entries.filter(e =>
      e.term.toLowerCase().includes(search.toLowerCase()) ||
      (e.pronunciation && e.pronunciation.toLowerCase().includes(search.toLowerCase())) ||
      (e.note && e.note.toLowerCase().includes(search.toLowerCase()))
    )
    : entries

  const totalPages = Math.ceil(filtered.length / pageSize)
  const paged = filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize)

  return (
    <div className="max-w-7xl mx-auto px-6 py-10">
      {/* Header */}
      <div className="mb-10">
        <h2 className="text-3xl font-black mb-3 tracking-tight text-slate-900">個人詞典</h2>
        <p className="text-text-muted max-w-2xl text-lg">
          新增自定義詞彙、專業術語或人名，提升 LLM 在「說話即貼上」流程中的語音辨識與自動校正精準度。
        </p>
      </div>

      {/* Add Form */}
      <section className="bg-white border border-border-light rounded-2xl p-8 mb-10 shadow-[0_2px_15px_-3px_rgba(0,0,0,0.07)]">
        <div className="flex items-center gap-2 mb-8">
          <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center">
            <span className="material-symbols-outlined text-primary text-xl">add_circle</span>
          </div>
          <h3 className="text-xl font-bold text-slate-800">新增詞彙至詞典</h3>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-end">
          <div className="lg:col-span-3">
            <label className="block text-sm font-bold mb-2.5 text-slate-700">
              詞彙 <span className="text-zinc-500">*</span>
            </label>
            <input
              type="text"
              value={newTerm}
              onChange={e => setNewTerm(e.target.value)}
              placeholder="例如：Kubernetes"
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all outline-none text-slate-900 placeholder:text-slate-400"
            />
          </div>
          <div className="lg:col-span-3">
            <label className="block text-sm font-bold mb-2.5 text-slate-700">
              發音提示 <span className="text-slate-400 font-normal">(選填)</span>
            </label>
            <input
              type="text"
              value={newPronunciation}
              onChange={e => setNewPronunciation(e.target.value)}
              placeholder="例如：K-U-B-E"
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all outline-none text-slate-900 placeholder:text-slate-400"
            />
          </div>
          <div className="lg:col-span-4">
            <label className="block text-sm font-bold mb-2.5 text-slate-700">
              備註說明 <span className="text-slate-400 font-normal">(選填)</span>
            </label>
            <input
              type="text"
              value={newNote}
              onChange={e => setNewNote(e.target.value)}
              placeholder="用於容器編排的專業術語"
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all outline-none text-slate-900 placeholder:text-slate-400"
            />
          </div>
          <div className="lg:col-span-2">
            <button
              onClick={handleAdd}
              className="w-full bg-zinc-900 hover:bg-zinc-800 text-white font-bold py-3.5 rounded-xl transition-all flex items-center justify-center gap-2 shadow-lg shadow-zinc-900/25 active:scale-[0.98] cursor-pointer"
            >
              <span className="material-symbols-outlined text-xl">add</span>
              <span>新增詞彙</span>
            </button>
          </div>
        </div>
      </section>

      {/* Table */}
      <div className="bg-white border border-border-light rounded-2xl overflow-hidden shadow-[0_2px_15px_-3px_rgba(0,0,0,0.07)]">
        {/* Table header */}
        <div className="px-8 py-5 border-b border-border-light flex flex-col sm:flex-row justify-between items-center bg-white gap-4">
          <h3 className="font-bold text-lg flex items-center gap-2 text-slate-800">
            <span className="material-symbols-outlined text-slate-400">list_alt</span>
            現有詞彙列表
            <span className="text-xs bg-slate-100 text-slate-500 px-3 py-1 rounded-full ml-2 font-semibold">
              {entries.length} 個項目
            </span>
          </h3>
          <div className="flex items-center gap-4 w-full sm:w-auto">
            <div className="relative w-full sm:w-64">
              <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-lg">search</span>
              <input
                type="text"
                value={search}
                onChange={e => { setSearch(e.target.value); setCurrentPage(0) }}
                placeholder="搜尋詞彙..."
                className="w-full pl-10 pr-4 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all"
              />
            </div>
          </div>
        </div>

        {/* Table content */}
        {filtered.length === 0 ? (
          <div className="text-center py-16">
            <span className="material-symbols-outlined text-5xl text-slate-200 mb-3 block">menu_book</span>
            <p className="text-slate-400 text-sm font-medium">尚無詞彙</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/50 text-slate-500 text-xs uppercase tracking-widest">
                  <th className="px-8 py-4 font-bold border-b border-border-light">詞彙 (Word)</th>
                  <th className="px-8 py-4 font-bold border-b border-border-light">發音 (Pronunciation)</th>
                  <th className="px-8 py-4 font-bold border-b border-border-light">備註 (Notes)</th>
                  <th className="px-8 py-4 font-bold border-b border-border-light text-center">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {paged.map((entry, idx) => (
                  <tr key={entry.id} className="table-row-hover transition-colors group">
                    <td className="px-8 py-5 font-bold text-slate-800">
                      {entry.term}
                    </td>
                    <td className="px-8 py-5 text-slate-600">{entry.pronunciation || '—'}</td>
                    <td className="px-8 py-5 text-sm text-slate-500">{entry.note || '—'}</td>
                    <td className="px-8 py-5 text-center">
                      <button
                        onClick={() => remove(entry.id)}
                        className="text-slate-300 hover:text-zinc-700 transition-colors p-2 rounded-lg hover:bg-zinc-100 cursor-pointer"
                      >
                        <span className="material-symbols-outlined">delete</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination */}
        {filtered.length > 0 && (
          <div className="px-8 py-5 bg-slate-50/50 border-t border-border-light flex justify-between items-center">
            <p className="text-xs font-medium text-slate-500">
              顯示 {currentPage * pageSize + 1} - {Math.min((currentPage + 1) * pageSize, filtered.length)} / {filtered.length} 個詞彙
            </p>
            <div className="flex gap-2">
              <button
                disabled={currentPage === 0}
                onClick={() => setCurrentPage(p => p - 1)}
                className={`px-4 py-1.5 text-xs font-bold border border-slate-200 rounded-lg bg-white transition-all shadow-sm cursor-pointer ${currentPage === 0 ? 'text-slate-400 cursor-not-allowed' : 'text-slate-600 hover:bg-slate-50 hover:border-slate-300'
                  }`}
              >
                上一頁
              </button>
              <button
                disabled={currentPage >= totalPages - 1}
                onClick={() => setCurrentPage(p => p + 1)}
                className={`px-4 py-1.5 text-xs font-bold border border-slate-200 rounded-lg bg-white transition-all shadow-sm cursor-pointer ${currentPage >= totalPages - 1 ? 'text-slate-400 cursor-not-allowed' : 'text-slate-600 hover:bg-slate-50 hover:border-slate-300'
                  }`}
              >
                下一頁
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Tip */}
      <div className="mt-10 flex items-start gap-5 p-6 bg-zinc-50 border border-zinc-200 rounded-2xl">
        <div className="bg-zinc-100 p-2 rounded-lg">
          <span className="material-symbols-outlined text-zinc-600">lightbulb</span>
        </div>
        <div>
          <h4 className="text-base font-bold text-slate-800 mb-1.5">小提示：提升辨識準確度</h4>
          <p className="text-sm text-slate-600 leading-relaxed">
            針對發音容易混淆的英文單字（如 Line 與 Lion），建議在「發音提示」欄位輸入接近的中文諧音或拆解發音，這能幫助 LLM 更精確地從聲譜中定位詞彙。
          </p>
        </div>
      </div>
    </div>
  )
}
