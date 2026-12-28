import ProjectIcon from '../Icon';
export function Icon({ name, size = 18 }: {
    name: string;
    size?: number;
}) { return <ProjectIcon name={name === 'chev' ? 'chevD' : name} size={size}/>; }
