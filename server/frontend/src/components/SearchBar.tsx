import type { Paper } from '../types';

interface Props {
  value: string;
  onChange: (value: string) => void;
}

export default function SearchBar({ value, onChange }: Props) {
  return (
    <div className="search-bar">
      <input
        type="text"
        placeholder="Search papers..."
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}
