import { Pencil, Trash2 } from "lucide-react";
import { formatConversationDate, parseConversationTitle, type Conversation } from "./chat-utils";

type Props = {
  title: string;
  list: Conversation[];
  currentId: string | null;
  editingId: string | null;
  titleDraft: string;
  relativeDates: boolean;
  onSelect: (id: string) => void;
  onStartRename: (c: Conversation) => void;
  onTitleDraftChange: (value: string) => void;
  onCommitRename: (id: string) => void;
  onCancelRename: () => void;
  onDelete: (id: string) => void;
};

/** One titled group of conversations in the sidebar ("Today", "Older"). */
export function ConversationGroup({
  title, list, currentId, editingId, titleDraft, relativeDates,
  onSelect, onStartRename, onTitleDraftChange, onCommitRename, onCancelRename, onDelete,
}: Props) {
  return (
    <div className="mb-5">
      <h3 className="px-3 mb-1.5 text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">{title}</h3>
      <div className="space-y-0.5">
        {list.map(c => {
          const { primary, secondary } = parseConversationTitle(c.title);
          const isActive = c.id === currentId;
          const isEditing = editingId === c.id;
          return (
            <div
              key={c.id}
              className={`group/item relative rounded-lg transition-colors ${isActive ? 'bg-secondary' : 'hover:bg-secondary/60'}`}
              onClick={() => { if (!isEditing) onSelect(c.id); }}
            >
              <div className="flex items-start min-w-0 px-3 py-2.5 pr-12">
                <div className="flex-1 min-w-0">
                  {isEditing ? (
                    <input
                      autoFocus
                      value={titleDraft}
                      onChange={(e) => onTitleDraftChange(e.target.value)}
                      onClick={(e) => e.stopPropagation()}
                      onBlur={() => onCommitRename(c.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.currentTarget.blur();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          onCancelRename();
                        }
                      }}
                      className="w-full bg-background border border-ring/60 rounded px-1.5 py-0.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
                      aria-label="Chat title"
                    />
                  ) : (
                    <div className="flex flex-col min-w-0 gap-0.5" title={c.title}>
                      <span className={`truncate text-sm leading-5 ${secondary ? 'font-semibold' : 'font-medium'} text-foreground`}>
                        {primary}
                      </span>
                      {secondary && (
                        <span className="truncate text-xs leading-4 text-muted-foreground">{secondary}</span>
                      )}
                    </div>
                  )}
                  {!isEditing && (
                    <span className="block mt-1 text-[10px] font-medium tracking-wide uppercase text-muted-foreground/90">
                      {formatConversationDate(c.updatedAt, relativeDates)}
                    </span>
                  )}
                </div>
              </div>
              {!isEditing && (
                <div className="absolute right-1.5 top-2 flex items-center gap-0.5 opacity-0 group-hover/item:opacity-100 focus-within:opacity-100 transition-opacity">
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); onStartRename(c); }}
                    title="Rename chat"
                    aria-label="Rename chat"
                    className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-background/60 transition-colors"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); onDelete(c.id); }}
                    title="Delete chat"
                    aria-label="Delete chat"
                    className="p-1.5 rounded-md text-muted-foreground hover:text-red-400 hover:bg-background/60 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
