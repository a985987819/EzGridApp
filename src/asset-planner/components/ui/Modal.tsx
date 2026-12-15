// ============================================================
// 通用弹窗组件 (v3 — 支持可配置最大高度)
// ============================================================

import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { useScrollHold } from '../../../ui/scrollHold';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  maxWidth?: string;
  maxHeight?: string;
  /** 点击遮罩是否关闭，默认 true */
  closeOnOverlay?: boolean;
}

export function Modal({
  open,
  onClose,
  title,
  children,
  maxWidth = 'max-w-md',
  maxHeight = 'max-h-[92vh]',
  closeOnOverlay = true,
}: ModalProps) {
  const overlayRef = useRef<HTMLDivElement>(null);

  // V9.114 宿主弹层口径：不改写 body.style.overflow（那会把滚动位置清 0），
  // 统一用宿主 useScrollHold 保住滚动位置/背景钉住。
  useScrollHold(open);

  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    if (open) window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/40"
      onClick={(e) => {
        if (closeOnOverlay && e.target === overlayRef.current) onClose();
      }}
    >
      <div
        className={`bg-white rounded-t-xl sm:rounded-xl shadow-xl w-full ${maxWidth} ${maxHeight} overflow-y-auto`}
        style={{
          animation: 'modalIn 0.2s ease-out',
          maxHeight: '92vh',
        }}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100 sticky top-0 bg-white z-10">
          <h3 className="text-lg font-semibold text-gray-900">{title}</h3>
          <button
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-gray-100 text-gray-400 hover:text-gray-600"
          >
            <X size={20} />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}
