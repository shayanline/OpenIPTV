import arabic from "./ar";
import bengali from "./bn";
import german from "./de";
import spanish from "./es";
import french from "./fr";
import hindi from "./hi";
import indonesian from "./id";
import italian from "./it";
import japanese from "./ja";
import korean from "./ko";
import dutch from "./nl";
import portuguese from "./pt";
import russian from "./ru";
import turkish from "./tr";
import chinese from "./zh-CN";
import ENGLISH from "./en";
import persian from "./fa";
import type { Locale } from "./registry";
import type { Message, MessageCatalog, MessageKey } from "./types";

const completedCatalog = (
  catalog: Partial<Record<MessageKey, Message>>,
): Partial<Record<MessageKey, Message>> => {
  const translated = (key: MessageKey) => catalog[key] ?? ENGLISH[key];
  const page = translated("remote.lineupResults");
  return {
    "library.otherEpisodes": translated("vod.episodes"),
    "lineup.title": translated("remote.lineup"),
    "lineup.channels": translated("remote.lineupChannels"),
    "lineup.items": translated("remote.lineupChannels"),
    "lineup.contentContext": translated("remote.lineupCategories"),
    "lineup.categories": translated("remote.lineupCategories"),
    "lineup.search": translated("remote.lineupSearch"),
    "lineup.revealHidden": translated("remote.lineupRevealHidden"),
    "lineup.hideHidden": translated("remote.lineupHide"),
    "lineup.order": translated("lineup.orderAlphabetical"),
    "lineup.categoryOrder": translated("remote.lineupCategories"),
    "lineup.itemOrder": translated("remote.lineupChannels"),
    "lineup.orderProvider": translated("remote.lineupRestore"),
    "lineup.orderNumber": translated("common.channelNumber"),
    "lineup.orderCustom": translated("common.changeIt"),
    "lineup.edit": translated("common.edit"),
    "lineup.providerName": translated("remote.lineupRestore"),
    "lineup.customName": translated("onboarding.playlistName"),
    "lineup.channelNumber": translated("common.channelNumber"),
    "lineup.visible": translated("remote.lineupShow"),
    "lineup.hidden": translated("channel.hidden"),
    "lineup.doneSorting": translated("common.done"),
    "lineup.noMatches": translated("remote.lineupEmpty"),
    "lineup.allCategories": translated("channel.categories"),
    "lineup.hideAll": translated("remote.lineupHide"),
    "lineup.showAll": translated("remote.lineupShow"),
    "lineup.invalidNumber": translated("remote.changeFailed"),
    "lineup.duplicateNumber": translated("remote.changeFailed"),
    "lineup.persistenceFailed": translated("remote.changeFailed"),
    "lineup.unavailable": translated("remote.lineupUnavailable"),
    "lineup.page": (values) =>
      typeof page === "function"
        ? page({ shown: values.current, total: values.total })
        : page
            .replace("{shown}", String(values.current))
            .replace("{total}", String(values.total)),
    "lineup.personalCategories": translated("remote.lineupPersonalCategories"),
    "lineup.personalCategoryName": translated("remote.lineupCreateCategory"),
    "lineup.createPersonalCategory": translated("remote.lineupCreateCategory"),
    "lineup.deletePersonalCategory": translated("remote.lineupDeleteCategory"),
    "lineup.deletePersonalQuestion": translated("remote.lineupDeleteCategory"),
    "lineup.deletePersonalBody": translated("remote.lineupRemoveMembership"),
    "lineup.personalCategoryRequired": translated("remote.changeFailed"),
    "lineup.personalCategoryLimit": translated("remote.changeFailed"),
    "lineup.unavailableTitle": translated("remote.lineupUnavailable"),
    "lineup.unavailable.channel-override": translated("remote.lineupChannels"),
    "lineup.unavailable.category-override": translated("remote.lineupCategories"),
    "lineup.unavailable.personal-membership": translated("remote.lineupMembers"),
    "lineup.unavailable.channel-placement": translated("remote.lineupMoveAfter"),
    "lineup.unavailable.category-placement": translated("remote.lineupMoveAfter"),
    "lineup.removeUnavailableQuestion": translated("remote.lineupRemoveUnavailable"),
    "lineup.removeUnavailableBody": translated("remote.lineupRemoveUnavailable"),
    "common.rename": translated("common.rename"),
    "lineup.sort": translated("lineup.sort"),
    "lineup.grab": translated("lineup.grab"),
    "lineup.release": translated("lineup.release"),
    "lineup.manageVisibility": translated("lineup.manageVisibility"),
    "lineup.visibilityHelp": translated("lineup.visibilityHelp"),
    "lineup.renameCategory": translated("lineup.renameCategory"),
    "lineup.editChannel": translated("lineup.editChannel"),
    "lineup.selectContentType": translated("lineup.selectContentType"),
    "lineup.retrySave": translated("lineup.retrySave"),
    "playlist.editCredentials": translated("playlist.editCredentials"),
    "playlist.editAddress": translated("playlist.editAddress"),
    "playlist.operationFailed": translated("playlist.operationFailed"),
    "remote.actions": translated("remote.actions"),
    "remote.breadcrumbs": translated("remote.breadcrumbs"),
    "remote.dangerZone": translated("remote.dangerZone"),
    "remote.deviceNameAndroidPhone": translated("remote.deviceNameAndroidPhone"),
    "remote.deviceNameAndroidTablet": translated("remote.deviceNameAndroidTablet"),
    "remote.deviceNameBrowser": translated("remote.deviceNameBrowser"),
    "remote.deviceNameIpad": translated("remote.deviceNameIpad"),
    "remote.deviceNameIphone": translated("remote.deviceNameIphone"),
    "remote.deviceNameLinux": translated("remote.deviceNameLinux"),
    "remote.deviceNameMac": translated("remote.deviceNameMac"),
    "remote.deviceNameWindows": translated("remote.deviceNameWindows"),
    "remote.displayOptions": translated("remote.displayOptions"),
    "remote.editPlaylist": translated("remote.editPlaylist"),
    "remote.lineupAddChannels": translated("remote.lineupAddChannels"),
    "remote.lineupEditCategory": translated("remote.lineupEditCategory"),
    "remote.lineupEditChannel": translated("remote.lineupEditChannel"),
    "remote.lineupLoadFailed": translated("remote.lineupLoadFailed"),
    "remote.lineupMoveDown": translated("remote.lineupMoveDown"),
    "remote.lineupMoveUp": translated("remote.lineupMoveUp"),
    "remote.lineupReorderHelp": translated("remote.lineupReorderHelp"),
    "remote.lineupSearchCategories": translated("remote.lineupSearchCategories"),
    "remote.lineupSearchTitles": translated("remote.lineupSearchTitles"),
    "remote.manageContent": translated("remote.manageContent"),
    "remote.manageNav": translated("remote.manageNav"),
    "remote.menu": translated("remote.menu"),
    "remote.pairedDevices": translated("remote.pairedDevices"),
    "remote.removePlaylist": translated("remote.removePlaylist"),
    "remote.unavailableTitle": translated("remote.unavailableTitle"),
    ...catalog,
  };
};

export const DEFAULT_CATALOG = ENGLISH;
const CATALOGS: Record<Locale, MessageCatalog> = {
  en: ENGLISH,
  fa: completedCatalog(persian),
  ar: completedCatalog(arabic),
  bn: completedCatalog(bengali),
  "zh-CN": completedCatalog(chinese),
  nl: completedCatalog(dutch),
  fr: completedCatalog(french),
  de: completedCatalog(german),
  hi: completedCatalog(hindi),
  id: completedCatalog(indonesian),
  it: completedCatalog(italian),
  ja: completedCatalog(japanese),
  ko: completedCatalog(korean),
  pt: completedCatalog(portuguese),
  ru: completedCatalog(russian),
  es: completedCatalog(spanish),
  tr: completedCatalog(turkish),
};

export function getCatalog(locale: Locale): MessageCatalog | undefined {
  return CATALOGS[locale];
}
