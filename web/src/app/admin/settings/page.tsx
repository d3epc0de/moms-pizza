"use client";

import { useState } from "react";
import { Calculator, LogOut, Save, Plus, Trash2, Store } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useBusinessStore, TableConfig } from "@/lib/store/businessStore";
import { useEmployeeStore } from "@/lib/store/employeeStore";
import { useAuditStore } from "@/lib/store/auditStore";
import AuthGuard from "@/components/AuthGuard";
import AdminNav from "@/components/admin/AdminNav";

export default function Settings() {
  const router = useRouter();
  const { businessName, subtitle, taxRate, receiptFooter, printMode, tables, updateConfig, addTable, removeTable, updateTable } = useBusinessStore();
  const { currentEmployee, logout } = useEmployeeStore();
  const { log: auditLog } = useAuditStore();
  
  // Local state for the config form
  const [formName, setFormName] = useState(businessName);
  const [formSubtitle, setFormSubtitle] = useState(subtitle);
  const [formTaxRate, setFormTaxRate] = useState(taxRate.toString());
  const [formFooter, setFormFooter] = useState(receiptFooter);
  const [formPrintMode, setFormPrintMode] = useState<'daemon' | 'browser'>(printMode || 'daemon');
  
  // Local state for tables
  const [newTableName, setNewTableName] = useState("");
  const [newTableCapacity, setNewTableCapacity] = useState("4");

  const handleSaveConfig = () => {
    updateConfig({
      businessName: formName,
      subtitle: formSubtitle,
      taxRate: parseFloat(formTaxRate) || 0,
      receiptFooter: formFooter,
      printMode: formPrintMode,
    });
    
    toast.success("Configuración guardada", { description: "Los cambios se aplicarán en todo el sistema." });
    if (currentEmployee) {
      auditLog('config_changed', currentEmployee.id, currentEmployee.name, `Actualizó configuración del negocio`);
    }
  };

  const handleAddTable = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTableName.trim()) return;
    
    addTable({
      name: newTableName,
      capacity: parseInt(newTableCapacity) || 4,
      active: true,
    });
    
    setNewTableName("");
    toast.success("Mesa agregada", { description: newTableName });
  };

  const handleDeleteTable = (id: string, name: string) => {
    if (confirm(`¿Eliminar la mesa "${name}"?`)) {
      removeTable(id);
      toast.error("Mesa eliminada");
    }
  };

  const handleToggleTable = (id: string, active: boolean) => {
    updateTable(id, { active: !active });
  };

  const handleLogout = () => {
    logout();
    router.push('/admin/login');
  };

  return (
    <AuthGuard allowedRoles={['admin']} redirectTo="/admin/login">
    <div className="min-h-screen bg-[#0f172a] text-slate-200 pb-24 md:pb-6 relative z-10 overflow-y-auto custom-scrollbar">
      
      {/* Header NavBar */}
      <div className="bg-slate-900/80 backdrop-blur-xl border-b border-slate-800/80 sticky top-0 z-40 mb-6 shadow-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4">
          <div className="flex justify-between items-center gap-4">
            <div className="flex items-center gap-3">
               <div className="bg-gradient-to-br from-emerald-400 to-emerald-600 p-2.5 rounded-2xl text-white shadow-lg shadow-emerald-500/20">
                 <Calculator size={22} />
               </div>
               <div>
                  <h1 className="text-xl md:text-2xl font-black text-white tracking-tight">Admin Central</h1>
                  <p className="text-xs text-slate-400 font-medium">{currentEmployee?.name || 'Panel de Control'}</p>
               </div>
            </div>
            
            <AdminNav />
            
            <div className="flex gap-2 items-center">
            </div>
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 grid grid-cols-1 lg:grid-cols-2 gap-8">
        
        {/* BUSINESS INFO */}
        <div className="glass-panel p-8 rounded-3xl h-fit border border-slate-700/50 shadow-2xl">
          <div className="flex items-center gap-3 mb-6 pb-6 border-b border-slate-700/50">
            <div className="p-3 bg-blue-500/20 text-blue-400 rounded-xl"><Store size={24} /></div>
            <div>
              <h2 className="text-xl font-bold text-white">Información del Negocio</h2>
              <p className="text-sm text-slate-400">Datos mostrados en el sistema y recibos</p>
            </div>
          </div>

          <div className="space-y-5">
            <div>
              <label className="block text-sm font-medium text-slate-300 mb-2">Nombre Comercial</label>
              <input
                type="text"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                className="w-full bg-slate-900 border border-slate-600 rounded-xl px-4 py-3 text-white focus:outline-none focus:ring-2 focus:ring-blue-500 transition-all"
                placeholder="Ej. Mom's Pizza"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-300 mb-2">Subtítulo / Lema</label>
              <input
                type="text"
                value={formSubtitle}
                onChange={(e) => setFormSubtitle(e.target.value)}
                className="w-full bg-slate-900 border border-slate-600 rounded-xl px-4 py-3 text-white focus:outline-none focus:ring-2 focus:ring-blue-500 transition-all"
                placeholder="Ej. Restaurante & Pizzería"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-300 mb-2">Porcentaje de Impuesto / Impoconsumo (%)</label>
              <input
                type="number"
                step="0.1"
                value={formTaxRate}
                onChange={(e) => setFormTaxRate(e.target.value)}
                className="w-full bg-slate-900 border border-slate-600 rounded-xl px-4 py-3 text-white focus:outline-none focus:ring-2 focus:ring-blue-500 transition-all"
                placeholder="Ej. 8"
              />
              <p className="text-xs text-slate-500 mt-1">Este valor se desglosará en el recibo impreso. Usa 0 si no aplicas impuestos.</p>
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-300 mb-2">Mensaje al pie del recibo</label>
              <textarea
                value={formFooter}
                onChange={(e) => setFormFooter(e.target.value)}
                rows={3}
                className="w-full bg-slate-900 border border-slate-600 rounded-xl px-4 py-3 text-white focus:outline-none focus:ring-2 focus:ring-blue-500 transition-all resize-none"
                placeholder="¡Gracias por visitarnos!"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-300 mb-2">Modo de Impresión</label>
              <select
                value={formPrintMode}
                onChange={(e) => setFormPrintMode(e.target.value as 'daemon' | 'browser')}
                className="w-full bg-slate-900 border border-slate-600 rounded-xl px-4 py-3 text-white focus:outline-none focus:ring-2 focus:ring-blue-500 transition-all"
              >
                <option value="daemon">Cola silenciosa USB (print-daemon)</option>
                <option value="browser">Diálogo del navegador (PDF / impresora local)</option>
              </select>
              <p className="text-xs text-slate-500 mt-1">Usa &ldquo;Cola silenciosa USB&rdquo; para imprimir sin diálogo desde cualquier dispositivo hacia el PC con print-daemon.</p>
            </div>

            <button
              onClick={handleSaveConfig}
              className="w-full bg-blue-600 hover:bg-blue-500 text-white font-bold py-4 rounded-xl transition-all shadow-lg shadow-blue-500/20 mt-4 flex justify-center gap-2"
            >
              <Save size={20} />
              Guardar Configuración
            </button>
          </div>
        </div>

        {/* TABLES MANAGEMENT */}
        <div className="glass-panel p-8 rounded-3xl border border-slate-700/50 shadow-2xl flex flex-col h-full max-h-[800px]">
          <div className="flex items-center justify-between mb-6 pb-6 border-b border-slate-700/50 shrink-0">
            <div>
              <h2 className="text-xl font-bold text-white">Gestión de Mesas y Barras</h2>
              <p className="text-sm text-slate-400">Zonas de consumo para los clientes</p>
            </div>
            <span className="bg-slate-800 text-slate-300 px-4 py-1.5 rounded-full text-sm font-bold border border-slate-700">
              Total: {tables.length}
            </span>
          </div>

          <form onSubmit={handleAddTable} className="flex gap-3 mb-6 shrink-0">
            <input
              type="text"
              value={newTableName}
              onChange={(e) => setNewTableName(e.target.value)}
              className="flex-1 bg-slate-900 border border-slate-600 rounded-xl px-4 py-3 text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
              placeholder="Nombre de mesa (ej. Mesa 5)"
              required
            />
            <button
              type="submit"
              disabled={!newTableName.trim()}
              className="bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-white px-5 py-3 rounded-xl font-bold transition-all shadow-lg flex items-center justify-center shrink-0"
            >
              <Plus size={20} />
            </button>
          </form>

          <div className="overflow-y-auto custom-scrollbar flex-1 -mx-4 px-4 pb-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {tables.map(table => (
                <div key={table.id} className={`flex items-center justify-between p-4 rounded-xl border transition-all ${
                  table.active ? 'bg-slate-800/80 border-slate-700' : 'bg-slate-900/50 border-slate-800/50 opacity-60'
                }`}>
                  <div className="flex items-center gap-3">
                    <button 
                      onClick={() => handleToggleTable(table.id, table.active)}
                      className={`w-4 h-4 rounded-full border-2 flex items-center justify-center transition-colors ${
                        table.active ? 'border-emerald-500 bg-emerald-500' : 'border-slate-500'
                      }`}
                    />
                    <div>
                      <p className={`font-bold ${table.active ? 'text-white' : 'text-slate-400'}`}>{table.name}</p>
                    </div>
                  </div>
                  <button 
                    onClick={() => handleDeleteTable(table.id, table.name)}
                    className="p-2 text-slate-500 hover:text-red-400 hover:bg-red-500/10 rounded-lg transition-colors"
                  >
                    <Trash2 size={18} />
                  </button>
                </div>
              ))}
            </div>
            
            {tables.length === 0 && (
              <div className="text-center py-12 text-slate-500">
                <p className="mb-2">No hay mesas configuradas.</p>
                <p className="text-sm">Agrega tu primera mesa usando el formulario de arriba.</p>
              </div>
            )}
          </div>
        </div>

      </div>
    </div>
    </AuthGuard>
  );
}
