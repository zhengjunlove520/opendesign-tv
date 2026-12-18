import { use } from 'react';
import { Button, buttonClasses, buttonSizes } from 'open-design-ui/button';
import RiArrowRightUpLine from 'open-design-ui/icons/arrow-right-up-line';
import RiDiscordLine from 'open-design-ui/icons/discord-line';
import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from 'open-design-ui/popover';
import feishuLogo from '../../assets/brands/feishu-color.svg';
import feishuQr from '../../assets/feishu-group.png';
import { communityChat } from '../../i18n/community-chat';
import { PortalContainer } from '../../productRoot';
import { useAppStore } from '../../store/useAppStore';
import { LazyStyle } from './LazyStyle';
import communityChatCss from './community-chat.css?inline';

// The QR and the desktop link must resolve to the same public group.
const feishuGroup = 'https://applink.feishu.cn/client/chat/chatter/add_by_link?link_token=8beg1013-8b60-46c7-82d8-5c4f26785c6f&qr_code=true';
const discordChannel = 'https://discord.com/channels/1479002485040480266/1583048898300215327';
const discordInvite = 'https://discord.gg/mHAjSMV6gz';

export function CommunityChat({ header = false }: { header?: boolean }) {
  const chat = useAppStore(s => communityChat[s.locale]);

  return (
    <Popover triggerMode={chat.platform === 'feishu' ? 'hover' : 'click'}>
      <LazyStyle id="community-chat" css={communityChatCss} />
      <PopoverTrigger render={
        <Button
          type="button"
          variant={header ? 'plain' : 'secondary'}
          className={header ? 'otv-header-pill' : undefined}
          aria-description={chat.platform === 'discord' ? chat.tooltip : undefined}
          data-icon-tooltip-side={header ? 'bottom' : undefined}
          data-testid="community-chat"
        >
          {chat.platform === 'feishu' ? (
            <img src={feishuLogo} width={18} height={18} alt="" draggable={false} />
          ) : (
            <RiDiscordLine size={15} aria-hidden="true" />
          )}
          <span>{chat.label}</span>
        </Button>
      } />
      <PopoverContent
        container={use(PortalContainer)}
        placement="bottom-end"
        positionerClassName="otv-od-positioner"
        className="otv-community-chat"
        arrow={false}
        sideOffset={6}
      >
        <PopoverTitle>{chat.title}</PopoverTitle>
        <PopoverDescription>{chat.description}</PopoverDescription>
        {chat.platform === 'feishu' && (
          <img src={feishuQr} width={212} height={212} alt={chat.title} />
        )}
        <div className="otv-community-actions">
          {chat.platform === 'discord' && (
            <a
              href={discordInvite}
              target="_blank"
              rel="noopener noreferrer"
              data-odui-component="link-button"
              className={buttonClasses('secondary', buttonSizes.sm)}
            >
              {chat.join}
            </a>
          )}
          <a
            href={chat.platform === 'feishu' ? feishuGroup : discordChannel}
            target="_blank"
            rel="noopener noreferrer"
            data-odui-component="link-button"
            className={buttonClasses('primary', buttonSizes.sm)}
          >
            {chat.open}
            <RiArrowRightUpLine size={14} aria-hidden="true" />
          </a>
        </div>
      </PopoverContent>
    </Popover>
  );
}
