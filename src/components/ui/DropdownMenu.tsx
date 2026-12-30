import React, { useEffect, useRef, useState } from 'react';

export interface DropdownItem {
  id: string;
  label: string;
  description?: string;
  icon?: React.ReactNode;
  danger?: boolean;
  onSelect: () => void;
}

export interface DropdownMenuProps {
  trigger: React.ReactNode;
  triggerLabel: string;
  items: DropdownItem[];
  align?: 'left' | 'right';
  header?: React.ReactNode;
}

export const DropdownMenu: React.FC<DropdownMenuProps> = ({
  trigger,
  triggerLabel,
  items,
  align = 'right',
  header,
}) => {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative inline-block">
      <button
        type="button"
        aria-label={triggerLabel}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((v) => !v)}
        className="cursor-pointer"
      >
        {trigger}
      </button>

      {open && (
        <div
          role="menu"
          className={`absolute ${align === 'right' ? 'right-0' : 'left-0'} mt-2 w-64 rounded-[var(--cl-radius-lg)] cl-glass-strong border border-[var(--cl-border-strong)] shadow-[var(--cl-shadow-lg)] p-1.5 z-50`}
        >
          {header && (
            <div className="px-3 py-2 border-b border-[var(--cl-border)] mb-1">{header}</div>
          )}
          <div className="space-y-0.5">
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                onClick={() => {
                  item.onSelect();
                  setOpen(false);
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-[var(--cl-radius-md)] text-left text-xs transition-colors cursor-pointer ${
                  item.danger
                    ? 'text-[var(--cl-expense)] hover:bg-[var(--cl-expense-subtle)]'
                    : 'text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)]'
                }`}
              >
                {item.icon && <span className="shrink-0">{item.icon}</span>}
                <div className="min-w-0 flex-1">
                  <div className="font-medium truncate">{item.label}</div>
                  {item.description && (
                    <div className="text-[11px] text-[var(--cl-text-muted)] truncate">
                      {item.description}
                    </div>
                  )}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
