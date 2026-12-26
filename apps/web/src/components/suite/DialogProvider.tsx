/** @format */

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Button, Input } from '@xernerx/react-ui';

export interface ConfirmDialogOptions {
	title: string;
	message: string;
	confirmLabel?: string;
	cancelLabel?: string;
	variant?: 'danger' | 'primary';
}

export interface PromptDialogOptions {
	title: string;
	message?: string;
	placeholder?: string;
	defaultValue?: string;
	confirmLabel?: string;
	cancelLabel?: string;
}

interface DialogContextValue {
	confirm: (options: ConfirmDialogOptions) => Promise<boolean>;
	prompt: (options: PromptDialogOptions) => Promise<string | null>;
}

const DialogContext = createContext<DialogContextValue | null>(null);

type ActiveDialog =
	| {
			kind: 'confirm';
			options: ConfirmDialogOptions;
			resolve: (value: boolean) => void;
	  }
	| {
			kind: 'prompt';
			options: PromptDialogOptions;
			resolve: (value: string | null) => void;
	  };

export function DialogProvider({ children }: { children: React.ReactNode }) {
	const [active, setActive] = useState<ActiveDialog | null>(null);
	const [draft, setDraft] = useState('');
	const activeRef = useRef<ActiveDialog | null>(null);
	activeRef.current = active;

	const closeWithCancel = useCallback(() => {
		const cur = activeRef.current;
		if (!cur) return;
		setActive(null);
		if (cur.kind === 'confirm') cur.resolve(false);
		else cur.resolve(null);
	}, []);

	const confirm = useCallback((options: ConfirmDialogOptions): Promise<boolean> => {
		return new Promise<boolean>((resolve) => {
			if (activeRef.current) {
				if (activeRef.current.kind === 'confirm') activeRef.current.resolve(false);
				else activeRef.current.resolve(null);
			}
			setActive({ kind: 'confirm', options, resolve });
		});
	}, []);

	const prompt = useCallback((options: PromptDialogOptions): Promise<string | null> => {
		return new Promise<string | null>((resolve) => {
			if (activeRef.current) {
				if (activeRef.current.kind === 'confirm') activeRef.current.resolve(false);
				else activeRef.current.resolve(null);
			}
			setDraft(options.defaultValue ?? '');
			setActive({ kind: 'prompt', options, resolve });
		});
	}, []);

	useEffect(() => {
		if (!active) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === 'Escape') {
				e.preventDefault();
				closeWithCancel();
			}
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, [active, closeWithCancel]);

	const handleSubmit = (e: React.FormEvent) => {
		e.preventDefault();
		const cur = activeRef.current;
		if (!cur) return;
		setActive(null);
		if (cur.kind === 'confirm') {
			cur.resolve(true);
		} else {
			const trimmed = draft.trim();
			cur.resolve(trimmed ? trimmed : null);
		}
	};

	const modalNode =
		active && typeof document !== 'undefined'
			? createPortal(
					<div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/55 p-4 backdrop-blur-md" onMouseDown={closeWithCancel}>
						<form
							onSubmit={handleSubmit}
							onMouseDown={(e) => e.stopPropagation()}
							className="w-full max-w-md rounded-3xl border border-(--border)/15 bg-(--foreground)/95 p-6 shadow-2xl backdrop-blur-xl space-y-4"
						>
							<div className="flex items-start justify-between gap-4">
								<div>
									<h2 className="text-base font-bold text-(--text)">{active.options.title}</h2>
									{active.options.message && <p className="mt-1 text-xs leading-relaxed text-(--text-muted)">{active.options.message}</p>}
								</div>
								<button
									type="button"
									onClick={closeWithCancel}
									className="cursor-pointer rounded-full border border-(--border)/10 bg-(--background)/50 p-1.5 text-(--text-muted) transition hover:text-(--text)"
									aria-label="Close"
								>
									<X className="h-4 w-4" />
								</button>
							</div>

							{active.kind === 'prompt' && (
								<Input
									autoFocus
									required
									value={draft}
									onChange={(e) => setDraft(e.target.value)}
									placeholder={active.options.placeholder}
									className="font-mono"
								/>
							)}

							<div className="flex justify-end gap-2 pt-1">
								<Button type="button" size="sm" variant="ghost" onClick={closeWithCancel}>
									{active.options.cancelLabel || 'Cancel'}
								</Button>
								<Button
									type="submit"
									size="sm"
									autoFocus={active.kind === 'confirm'}
									variant={active.kind === 'confirm' ? (active.options.variant ?? 'danger') : 'primary'}
								>
									{active.options.confirmLabel || (active.kind === 'confirm' ? 'Confirm' : 'Create')}
								</Button>
							</div>
						</form>
					</div>,
					document.body
				)
			: null;

	return (
		<DialogContext.Provider value={{ confirm, prompt }}>
			{children}
			{modalNode}
		</DialogContext.Provider>
	);
}

export function useDialog(): DialogContextValue {
	const ctx = useContext(DialogContext);
	if (!ctx) {
		throw new Error('useDialog must be used within a DialogProvider');
	}
	return ctx;
}
