import { DAVCollection, DAVModel, DAVObject } from '/lib/models/dav.ts';
import { AppConfig } from '/lib/config.ts';
import { parseVCard } from '/public/ts/utils/contacts.ts';

export interface Contact extends DAVObject {
  firstName?: string;
  lastName?: string;
  middleNames?: string[];
  title?: string;
  email?: string;
  phone?: string;
  notes?: string;
}

export interface AddressBook extends DAVCollection {}

const contactsConfig = await AppConfig.getContactsConfig();

export class ContactModel {
  static async list(
    userId: string,
    addressBookId: string,
  ): Promise<Contact[]> {
    const client = new DAVModel(contactsConfig.cardDavUrl, userId);

    const addressBookUrl = client.collectionUrl(addressBookId);

    const davContacts = await client.fetchVCards(addressBookUrl);

    const contacts: Contact[] = davContacts.map((davContact) => {
      return {
        ...davContact,
        ...parseVCard(davContact.data || '')[0],
      };
    });

    return contacts;
  }

  static async get(
    userId: string,
    addressBookId: string,
    contactId: string,
  ): Promise<Contact | undefined> {
    const contacts = await this.list(userId, addressBookId);

    return contacts.find((contact) => contact.uid === contactId);
  }

  static async create(
    userId: string,
    addressBookId: string,
    contactId: string,
    vCard: string,
  ): Promise<void> {
    const client = new DAVModel(contactsConfig.cardDavUrl, userId);

    const addressBookUrl = client.collectionUrl(addressBookId);

    await client.createObject(`${addressBookUrl}${encodeURIComponent(contactId)}.vcf`, vCard, 'vcard');
  }

  static async update(
    userId: string,
    contactUrl: string,
    vCard: string,
  ): Promise<void> {
    const client = new DAVModel(contactsConfig.cardDavUrl, userId);

    await client.updateObject(contactUrl, vCard, 'vcard');
  }

  static async delete(
    userId: string,
    contactUrl: string,
  ): Promise<void> {
    const client = new DAVModel(contactsConfig.cardDavUrl, userId);

    await client.deleteObject(contactUrl);
  }

  static async listAddressBooks(
    userId: string,
  ): Promise<AddressBook[]> {
    const client = new DAVModel(contactsConfig.cardDavUrl, userId);

    const davAddressBooks = await client.fetchAddressBooks();

    return davAddressBooks.map((addressBook) => ({
      ...addressBook,
      uid: addressBook.url.split('/').filter(Boolean).pop()!,
    }));
  }

  static async createAddressBook(
    userId: string,
    name: string,
  ): Promise<void> {
    const addressBookId = crypto.randomUUID();
    const client = new DAVModel(contactsConfig.cardDavUrl, userId);
    const addressBookUrl = client.collectionUrl(addressBookId);

    await client.createAddressBook(addressBookUrl, name);
  }

  static async deleteAddressBook(
    userId: string,
    addressBookId: string,
  ): Promise<void> {
    const client = new DAVModel(contactsConfig.cardDavUrl, userId);

    const addressBookUrl = client.collectionUrl(addressBookId);

    await client.deleteObject(addressBookUrl);
  }
}
