import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface CustomSelectOption {
  value: string;
  label: string;
  group?: string;
  hint?: string;
}

interface CustomSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: CustomSelectOption[];
  ariaLabel?: string;
  className?: string;
  buttonClassName?: string;
  disabled?: boolean;
}

export const CustomSelect: React.FC<CustomSelectProps> = ({
  value,
  onChange,
  options,
  ariaLabel,
  className = '',
  buttonClassName = '',
  disabled = false,
}) => {
  const [open, setOpen] = useState(false);
  const [openUpward, setOpenUpward] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const listboxId = useId();

  const selectedOption = options.find((opt) => opt.value === value) || options[0];

  useEffect(() => {
    if (!open) return;

    const handleOutside = (e: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };

    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  const handleToggle = () => {
    if (disabled) return;
    if (!open && containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      setOpenUpward(spaceBelow < 250 && rect.top > spaceBelow);
    }
    setOpen((prev) => !prev);
  };

  // Preserve insertion order of groups
  const groupedSections: { groupName: string | null; items: CustomSelectOption[] }[] = [];
  for (const opt of options) {
    const g = opt.group || null;
    const existing = groupedSections.find((sec) => sec.groupName === g);
    if (existing) {
      existing.items.push(opt);
    } else {
      groupedSections.push({ groupName: g, items: [opt] });
    }
  }

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-label={ariaLabel}
        onClick={handleToggle}
        className={`flex w-full items-center justify-between gap-2 rounded-lg border bg-panel px-3 py-2 text-left text-xs font-medium text-zinc-800 transition-colors outline-none disabled:opacity-50 ${
          open ? 'border-accent bg-white' : 'border-zinc-200 hover:border-zinc-300'
        } ${buttonClassName}`}
      >
        <span className="min-w-0 flex-1 truncate">{selectedOption?.label || 'Select option'}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-zinc-500 transition-transform duration-150 ${
            open ? 'rotate-180 text-accent' : ''
          }`}
        />
      </button>

      {open && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel}
          className={`absolute left-0 right-0 z-50 max-h-[260px] max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-zinc-200/95 bg-white p-1.5 shadow-lg ${
            openUpward ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
          }`}
        >
          {groupedSections.map((section) => (
            <div key={section.groupName || '__ungrouped'} className="mb-1 last:mb-0">
              {section.groupName && (
                <div className="px-2.5 py-1.5 text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
                  {section.groupName}
                </div>
              )}
              <div className="flex flex-col gap-0.5">
                {section.items.map((opt) => {
                  const isSelected = opt.value === value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => {
                        onChange(opt.value);
                        setOpen(false);
                      }}
                      className={`flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                        isSelected
                          ? 'bg-selected font-semibold text-accent'
                          : 'font-medium text-zinc-700 hover:bg-panel hover:text-zinc-900'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="leading-snug break-words">{opt.label}</p>
                        {opt.hint && (
                          <p className="mt-0.5 leading-snug break-words text-[10px] font-normal text-zinc-500">
                            {opt.hint}
                          </p>
                        )}
                      </div>
                      {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-accent" />}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
