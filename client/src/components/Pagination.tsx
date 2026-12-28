import {Button} from './ui';
export interface Paged<T> {
    items: T[];
    page: number;
    page_size: number;
    total: number;
    pages: number;
}
export default function Pagination({ page, pages, total, onChange, disabled = false }: {
    page: number;
    pages: number;
    total: number;
    onChange: (p: number) => void;
    disabled?: boolean;
}) { return <nav className="pagination" aria-label="数据分页"><span>共 {total} 条</span><Button className="button small secondary" disabled={disabled || page <= 1} onClick={() => onChange(page - 1)}>上一页</Button><span>第 {page} / {Math.max(1, pages)} 页</span><Button className="button small secondary" disabled={disabled || page >= pages} onClick={() => onChange(page + 1)}>下一页</Button></nav>; }
