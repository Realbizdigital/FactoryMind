'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Factory, LayoutDashboard, AlertTriangle, Bot, UserCheck, FileText } from 'lucide-react';
import {
  Sidebar,
  SidebarHeader,
  SidebarContent,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarFooter,
} from '@/components/ui/sidebar';
import { Separator } from '@/components/ui/separator';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { PlaceHolderImages } from '@/lib/placeholder-images';

const AppSidebar = () => {
  const pathname = usePathname();
  const userAvatar = PlaceHolderImages.find((img) => img.id === 'user-avatar');

  const menuItems = [
    { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { href: '/dashboard/fault-detection', label: 'Fault Detection', icon: AlertTriangle },
    { href: '/dashboard/optimization', label: 'Optimization', icon: Bot },
    { href: '/dashboard/ergonomics', label: 'Ergonomics', icon: UserCheck },
    { href: '/dashboard/reporting', label: 'Reporting', icon: FileText },
  ];

  return (
    <Sidebar>
      <SidebarHeader>
        <div className="flex items-center gap-3 p-2">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary text-primary-foreground">
             <Factory className="h-6 w-6" />
          </div>
          <span className="text-lg font-semibold text-sidebar-foreground">FactoryMind</span>
        </div>
      </SidebarHeader>
      <SidebarContent>
        <SidebarMenu>
          {menuItems.map((item) => (
            <SidebarMenuItem key={item.href}>
              <SidebarMenuButton
                asChild
                isActive={pathname === item.href || (item.href !== '/dashboard' && pathname.startsWith(item.href))}
                tooltip={{ children: item.label, side: 'right' }}
              >
                <Link href={item.href}>
                  <item.icon />
                  <span>{item.label}</span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
      </SidebarContent>
      <SidebarFooter>
        <Separator className="my-1" />
        <div className="flex items-center gap-3 p-2">
            <Avatar>
                {userAvatar && <AvatarImage src={userAvatar.imageUrl} alt={userAvatar.description} />}
                <AvatarFallback>U</AvatarFallback>
            </Avatar>
            <div className="flex flex-col overflow-hidden">
                <span className="text-sm font-medium truncate">Operator</span>
                <span className="text-xs text-sidebar-foreground/70 truncate">operator@factorymind.ai</span>
            </div>
        </div>
      </SidebarFooter>
    </Sidebar>
  );
};

export default AppSidebar;
